import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, resolve, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Security invariant (docket S16 review): a workflow that calls a server with
 * a secret never prints the answer.
 *
 * The repository is public, and so are its Actions logs. The deploy hook
 * (prewarm-on-deploy.yml) called the prewarm route with BACKFILL_ADMIN_SECRET
 * after every production deploy, and curl printed the 200's body into the
 * run's log: every warmed organization's id and its warehouses' ids, their
 * item, book and charter counts and timings, and the text of any read that
 * failed (the loaders keep a failure's own text in those results). GitHub
 * masks the secret in a log, never the answer. The step decides by curl's
 * exit status alone, so the body is discarded and only the status printed.
 *
 * What the census reads: every workflow's and local composite action's
 * `run:` blocks (an action is composite by the `using:` under its `runs:`),
 * and what they run: a shell script (`bash x.sh`, `./x.sh`, `source x.sh`,
 * `bash -c '...'`, an eval or trap string, find -exec), a package.json
 * script run with pnpm, npm or yarn (with the words given after its name),
 * and a pnpm or turbo fan-out, read in every workspace package that has the
 * script (a filter only narrows that). Each is split into single commands on
 * the shell's own separators (; && || | & and new lines, outside quotes); a
 * $(...) or backquoted substitution is read as commands too, and env, sudo,
 * timeout, nice and the like (also by a path, /usr/bin/env) are read
 * through. A program run by its path (./scripts/psql, tools/wget) is the
 * repository's file whatever its name, since the shell never looks a word
 * with a '/' up on PATH: a shell script by its first line is read, any other
 * program is unresolved. One named like a program the census follows (a
 * shell, pnpm, npm, yarn, npx, bunx, turbo, find, eval or trap, or a wrapper
 * such as env) most likely runs that program, so what its arguments run is
 * read by that name as well (./bin/pnpm run deploy reads the deploy script);
 * one the repository does not hold (node_modules/.bin/turbo) is a program an
 * earlier step made, and goes by its name. A bare name is looked
 * up on PATH, where a repository file of that name where the step runs (or
 * at the root) would come first were its directory on PATH, so that file is
 * read as well. A function is read at each call, with the variables as they
 * stand there (a global assigned from a secret after the definition is one)
 * and its parameters from the call, wherever the shell got it: from the same
 * script, or from a file that it, or a file it sourced, sourced. What a
 * sourced file assigns, its caller has.
 *
 * What the census cannot read is unresolved, and the test fails until each is
 * read by hand and given a reason in READ_BY_HAND: an interpreter (node,
 * python, ...), a test runner (vitest, jest, playwright, rspec, go test,
 * xcodebuild test, ...), a load-test runner (k6, artillery, locust, hurl),
 * make and the other task runners, xargs, a repository program that is not a
 * shell script, a program, script, task or package named by a variable
 * (npm run "$X", turbo "$@", npx "$TOOL", find "$@"), an HTTP client other
 * than curl, a database or network client (psql, pg_dump, redis-cli, nc,
 * ...), an action passed a secret (in its step, by its job's or the
 * workflow's env:, or by its own input's default) unless it is a local
 * composite one, a run block in another shell, an npm or yarn workspace
 * fan-out, anything past the depth limit, and a program that has a curl
 * command among its arguments (a wrapper WRAPPERS does not list). So is what
 * changes the file a bare name runs, or the config file curl reads by
 * itself: a directory added to $GITHUB_PATH; PATH, HOME, CURL_HOME or
 * XDG_CONFIG_HOME set, in a script, through $GITHUB_ENV or in an env:; a
 * curlrc named; and a repository file put into a bin directory. Any other
 * program (jq, tar, next build, a CLI that pnpm dlx fetches) is taken for
 * what it is: the census does not read it.
 *
 * A reason read by hand holds only while what it relies on holds. So each
 * READ_BY_HAND entry also records the secrets in the call's environment (what
 * the env: of its step, job or workflow maps from a secret, any name a step
 * writes to $GITHUB_ENV or $GITHUB_OUTPUT from one, any name the shell
 * assigns or exports from one, and every secret its own run block pastes
 * in), every secret its job uses in any step (the steps share a runner, so
 * one can leave a secret in a file for another), a hash of each repository
 * file the call runs (a repository program, the files named on its command
 * line, inline ones too (--file=x), the module python -m runs, the files a
 * runner reads by itself (a Makefile, the package.json run-s reads), what
 * `node --test` finds, a local action's whole directory, and what they import
 * from the repository), and, for a call inside a script or function called
 * with arguments, each such call and the files its arguments name ("$@" runs
 * what the caller passes). When any of these changes, the call is unresolved
 * again until someone reads it again. A call whose files the census cannot
 * list (a whole test suite) records none, so its reason can rest only on its
 * environment, its job and its calls.
 *
 * A secret is ${{ secrets }} in any form or github.token; an env., inputs.,
 * vars., steps.<id>.outputs. or needs.<job>.outputs. name that a workflow maps
 * from one (env:, with:, outputs:, an input's default, a line written to
 * $GITHUB_ENV or $GITHUB_OUTPUT) or that is named like SECRET, TOKEN, KEY or
 * PASSWORD; a shell variable mapped, assigned (also by for, printf -v or
 * set --) or named that way; a curl variable imported from one; and the
 * arguments of a script or function called with one.
 *
 * A curl sends a secret when one of its words uses a secret, or it has an
 * Authorization, Proxy-Authorization or Cookie header, headers read from a
 * file, a body, form part, query, header or URL read from a file or standard
 * input (--data @file, --json @-, -F name=<file, --data-urlencode name@file,
 * --url-query @file, -T, --etag-compare, --url @file), or a credential,
 * cookie, netrc, config or client-certificate option. What curl reads from a
 * file or standard input is not in the workflow, so the census cannot tell
 * that it holds no secret; nor can it tell for a value that opens with an
 * expansion ("$BODY" may hold @file), an option curl's manual does not list,
 * or a list of words ("${OPTS[@]}"), so these count as sending one too.
 * Nor can it see what a command printed or a file held ($(cat token.txt), a
 * variable assigned from one or read with read): a curl that sends such a
 * value and keeps its answer is unresolved. A curl that sends a secret must:
 * - write every answer to exactly /dev/null: one -o /dev/null per URL, after
 *   each --next too. A URL that may expand to several transfers (a {..} or
 *   [..] glob, or an expansion whose text the census cannot see) needs
 *   --globoff; an unquoted expansion fails outright, since the shell can
 *   split it into several URLs, and so does an --url that may read its URLs
 *   from a file (--url @file, or --url "$X"): give the URL as a word of its
 *   own;
 * - not print headers, a trace or a URL: no -v, -i, --show-headers, --trace*
 *   or --libcurl, no -D, -c, --etag-save or a trace to anything but
 *   /dev/null, no -w variable outside the safe list, no --output-dir, and no
 *   -K (options from a file the census cannot see);
 * - not pipe its output into another command;
 * - use only options curl's manual lists. An unknown one fails, since the
 *   census cannot tell what it prints. A long option's value may follow it
 *   (--output -) or be inline (--output=-).
 * A step decides by curl's exit status, or by a status code captured with
 * -w '%{http_code}'.
 */

const REPO_ROOT = resolve(__dirname, '../../../..');

// ─── What a secret looks like ──────────────────────────────────────────────

/** A name that reads like a credential is treated as one. */
const SECRET_NAME = /SECRET|TOKEN|KEY|PASSWORD|PASSWD|CREDENTIAL/i;
/** A GitHub expression. The runner pastes its value into the script. */
const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;
/** A context read whole, as toJSON(secrets) or toJSON(env) do. */
const WHOLE_CONTEXT =
  /\b(?:secrets|github|env|inputs|vars|steps|needs|jobs|matrix)\b(?!\s*[.[\w-])/;
/** A shell variable or positional parameter: $X, ${X...}, ${#X}, ${!X}, $1, $@. */
const SHELL_VARIABLE = /\$\{?[#!]?([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*])/g;
/** A curl variable, which an --expand-* option reads: {{X}}. */
const CURL_VARIABLE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)/g;
/** The parameters of a script or function called with a secret ($0 too, for bash -c). */
const POSITIONAL = ['@', '*', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const AUTH_HEADER = /^\s*(?:(?:proxy-)?authorization|cookie)\s*:/i;

function expressionUsesSecret(expression: string, names: ReadonlySet<string>): boolean {
  // A property named in brackets is a name too: env['HOOK_TOKEN'].
  const indexed = [...expression.matchAll(/\[\s*'((?:[^']|'')*)'\s*\]/g)].map((m) => m[1] ?? '');
  const code = expression.replace(/'(?:[^']|'')*'/g, "''");
  const words: string[] = code.match(/[A-Za-z_][\w-]*/g) ?? [];
  return (
    words.includes('secrets') ||
    WHOLE_CONTEXT.test(code) ||
    // An index the census cannot read, as in env[format('{0}_KEY', x)].
    /\[\s*(?![\d'\s])/.test(code) ||
    [...words, ...indexed].some((name) => SECRET_NAME.test(name) || names.has(name))
  );
}

/** Whether a word, a line or a YAML value uses a secret. */
function usesSecret(raw: string, names: ReadonlySet<string>): boolean {
  for (const m of raw.matchAll(EXPRESSION)) {
    if (expressionUsesSecret(m[1] ?? '', names)) return true;
  }
  const shell = raw.replace(EXPRESSION, '');
  for (const m of [...shell.matchAll(SHELL_VARIABLE), ...shell.matchAll(CURL_VARIABLE)]) {
    const name = m[1] ?? '';
    if (names.has(name) || (/^[A-Za-z_]/.test(name) && SECRET_NAME.test(name))) return true;
    // ${10} and on, when the parameters hold a secret.
    if (/^\d{2,}$/.test(name) && names.has('9')) return true;
  }
  return false;
}

// ─── The shell, as far as the census needs it ──────────────────────────────

interface Word {
  /** As written, quotes included. */
  raw: string;
  /** As the command receives it: quotes removed, variables left as written. */
  value: string;
}

interface Command {
  words: Word[];
  /** 1-based line in its script. */
  line: number;
  /** Its standard output goes into the next command of a pipeline. */
  piped: boolean;
  /** $(...) and `...` substitutions inside it, each a script of its own. */
  nested: Array<{ script: string; line: number }>;
  /** Here-document bodies fed to it. */
  heredocs: string[];
  /** The functions whose bodies it is in, outermost first. */
  fn: string[];
}

/** A function's name, as a definition gives it: NAME() or function NAME. */
const FUNCTION_NAME = /^[A-Za-z_][\w-]*$/;

function count(text: string, ch: string): number {
  return text.split(ch).length - 1;
}

/** Index of the quote that closes the single-quoted string opening at `open`. */
function singleQuoteEnd(s: string, open: number): number {
  const end = s.indexOf("'", open + 1);
  return end === -1 ? s.length - 1 : end;
}

/** Index of the quote that closes the $'...' string whose quote is at `open`. */
function ansiQuoteEnd(s: string, open: number): number {
  let j = open + 1;
  while (j < s.length && s.charAt(j) !== "'") j += s.charAt(j) === '\\' ? 2 : 1;
  return Math.min(j, s.length - 1);
}

/** Index of the quote that closes the double-quoted string opening at `open`. */
function doubleQuoteEnd(s: string, open: number): number {
  let j = open + 1;
  while (j < s.length && s.charAt(j) !== '"') {
    if (s.charAt(j) === '\\') j += 2;
    else if (s.charAt(j) === '$' && s.charAt(j + 1) === '(') j = closeOf(s, j + 1, '(', ')') + 1;
    else j++;
  }
  return Math.min(j, s.length - 1);
}

/** Index of the backquote that closes the substitution opening at `open`. */
function backquoteEnd(s: string, open: number): number {
  let j = open + 1;
  while (j < s.length && s.charAt(j) !== '`') j += s.charAt(j) === '\\' ? 2 : 1;
  return Math.min(j, s.length - 1);
}

/** Index of the `closeCh` that closes the `openCh` at `open`, skipping quotes. */
function closeOf(s: string, open: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let j = open; j < s.length; j++) {
    const ch = s.charAt(j);
    if (ch === '\\') j++;
    else if (ch === "'" && openCh === '(') j = singleQuoteEnd(s, j);
    else if (ch === '"') j = doubleQuoteEnd(s, j);
    else if (ch === openCh) depth++;
    else if (ch === closeCh && --depth === 0) return j;
  }
  return s.length - 1;
}

/** Index of the `)` that closes the array NAME=( ... ) opening at `open`. */
function arrayEnd(s: string, open: number): number {
  let wordStart = true;
  for (let j = open + 1; j < s.length; j++) {
    const ch = s.charAt(j);
    if (ch === ')') return j;
    if (ch === '#' && wordStart) {
      // A comment inside the array: its quotes and parentheses are text.
      const end = s.indexOf('\n', j);
      if (end === -1) return s.length - 1;
      j = end;
      continue;
    }
    if (ch === '\\') j++;
    else if (ch === "'") j = singleQuoteEnd(s, j);
    else if (ch === '"') j = doubleQuoteEnd(s, j);
    else if (ch === '$' && s.charAt(j + 1) === '(') j = closeOf(s, j + 1, '(', ')');
    else if (ch === '$' && s.charAt(j + 1) === '{') j = closeOf(s, j + 1, '{', '}');
    wordStart = /\s/.test(ch);
  }
  return s.length - 1;
}

/** An assignment word: NAME=value, NAME+=value, NAME[i]=value. */
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=([\s\S]*)$/;
/** Reserved words that can come before a command's first word. */
const RESERVED = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', 'time']);

/** Index of the `)` that ends the case pattern starting at `open`: a|b) or (a|b). */
function patternEnd(s: string, open: number): number {
  for (let j = s.charAt(open) === '(' ? open + 1 : open; j < s.length; j++) {
    const ch = s.charAt(j);
    if (ch === '\\') j++;
    else if (ch === "'") j = singleQuoteEnd(s, j);
    else if (ch === '"') j = doubleQuoteEnd(s, j);
    else if (ch === ')') return j;
  }
  return s.length - 1;
}

function parseShell(s: string): Command[] {
  const commands: Command[] = [];
  let line = 1;
  const blank = (): Command => ({
    words: [],
    line,
    piped: false,
    nested: [],
    heredocs: [],
    fn: [],
  });
  let cur = blank();
  // In an object, so what the helpers below assign is not narrowed away.
  const state: {
    word: Word | null;
    heredocNext: { strip: boolean } | null;
    /** Inside [[ ... ]], where && || ( ) are the test's own words. */
    test: boolean;
    /** case WORD read, `in` not yet. */
    casePending: boolean;
    /** `in` read: a pattern comes next, not a command. */
    afterIn: boolean;
    /** A case pattern (a|b) or esac comes next. */
    pattern: boolean;
    caseDepth: number;
    /** NAME() or function NAME read: its body comes next. */
    fnHeader: string | null;
    /** The function bodies open here, innermost last: { ... } or ( ... ), and how deep. */
    frames: Array<{ name: string; depth: number; paren: boolean }>;
  } = {
    word: null,
    heredocNext: null,
    test: false,
    casePending: false,
    afterIn: false,
    pattern: false,
    caseDepth: 0,
    fnHeader: null,
    frames: [],
  };
  let pendingHeredocs: Array<{ delimiter: string; strip: boolean; into: string[] }> = [];

  const add = (raw: string, value = raw) => {
    const word = (state.word ??= { raw: '', value: '' });
    word.raw += raw;
    word.value += value;
  };
  const endWord = () => {
    const word = state.word;
    if (!word) return;
    if (state.heredocNext) {
      pendingHeredocs.push({ delimiter: word.value, ...state.heredocNext, into: cur.heredocs });
      state.heredocNext = null;
    } else {
      const first = cur.words.every((before) => RESERVED.has(before.value));
      if (first && word.raw === '[[') state.test = true;
      else if (state.test && word.raw === ']]') state.test = false;
      else if (first && word.raw === 'case') state.casePending = true;
      else if (state.casePending && word.raw === 'in') {
        state.casePending = false;
        state.afterIn = true;
      } else if (first && word.raw === 'esac' && state.caseDepth > 0) state.caseDepth--;
      // A function's body: NAME() { ... }, function NAME { ... }, and the
      // { ... } groups inside it, so a call can read the body alone.
      const top = state.frames.at(-1);
      const header = cur.words.length === 2 && cur.words[0]?.value === 'function';
      if (word.raw === '{' && first && state.fnHeader !== null) {
        state.frames.push({ name: state.fnHeader, depth: 1, paren: false });
        state.fnHeader = null;
      } else if (word.raw === '{' && header && FUNCTION_NAME.test(cur.words[1]?.value ?? '')) {
        state.frames.push({ name: cur.words[1]?.value ?? '', depth: 1, paren: false });
      } else if (word.raw === '{' && first && top && !top.paren) {
        top.depth++;
      } else if (word.raw === '}' && first && top && !top.paren) {
        if (--top.depth === 0) state.frames.pop();
      } else if (first) {
        // NAME() and then anything but a body the census tracks.
        state.fnHeader = null;
      }
      cur.words.push(word);
    }
    state.word = null;
  };
  const endCommand = (piped = false) => {
    endWord();
    const [keyword, name] = cur.words;
    if (
      cur.words.length === 2 &&
      keyword?.value === 'function' &&
      FUNCTION_NAME.test(name?.value ?? '') &&
      cur.nested.length === 0
    ) {
      // function NAME, its body on the next line: a definition, not a command.
      state.fnHeader = name?.value ?? null;
    } else if (cur.words.length > 0 || cur.nested.length > 0) {
      cur.piped = piped;
      cur.fn = state.frames.map((frame) => frame.name);
      commands.push(cur);
    }
    cur = blank();
  };

  let i = 0;
  while (i < s.length) {
    if (state.afterIn) {
      // case WORD in: what follows is a pattern.
      endCommand();
      state.afterIn = false;
      state.caseDepth++;
      state.pattern = true;
    }
    if (state.pattern && !state.word) {
      const blank = /^[ \t\r\n;]+/.exec(s.slice(i))?.[0] ?? '';
      line += count(blank, '\n');
      i += blank.length;
      cur.line = line;
      if (s.charAt(i) === '#') {
        const end = s.indexOf('\n', i);
        i = end === -1 ? s.length : end;
        continue;
      }
      state.pattern = false;
      if (i >= s.length || /^esac(?![\w-])/.test(s.slice(i))) continue;
      // The pattern is not a command: skip to its `)`.
      const close = patternEnd(s, i);
      line += count(s.slice(i, close), '\n');
      i = close + 1;
      cur.line = line;
      continue;
    }
    const c = s.charAt(i);
    const d = s.charAt(i + 1);
    if (c === '\\' && d === '\n') {
      // A continuation line: one command.
      i += 2;
      line++;
    } else if (c === '\\') {
      add(c + d, d);
      i += 2;
    } else if (c === "'") {
      const end = singleQuoteEnd(s, i);
      const body = s.slice(i + 1, end);
      add(s.slice(i, end + 1), body);
      line += count(body, '\n');
      i = end + 1;
    } else if (c === '$' && d === "'") {
      const end = ansiQuoteEnd(s, i + 1);
      add(s.slice(i, end + 1), s.slice(i + 2, end));
      i = end + 1;
    } else if (c === '"') {
      const end = doubleQuoteEnd(s, i);
      let value = '';
      for (let j = i + 1; j < end;) {
        if (s.charAt(j) === '\\') {
          value += s.charAt(j + 1);
          j += 2;
        } else if ((s.charAt(j) === '$' && s.charAt(j + 1) === '(') || s.charAt(j) === '`') {
          const close = s.charAt(j) === '`' ? backquoteEnd(s, j) : closeOf(s, j + 1, '(', ')');
          const inner = s.charAt(j) === '`' ? s.slice(j + 1, close) : s.slice(j + 2, close);
          if (!inner.startsWith('(')) {
            cur.nested.push({ script: inner, line: line + count(s.slice(i, j), '\n') });
          }
          value += s.slice(j, close + 1);
          j = close + 1;
        } else {
          value += s.charAt(j);
          j++;
        }
      }
      const raw = s.slice(i, end + 1);
      add(raw, value);
      line += count(raw, '\n');
      i = end + 1;
    } else if ((c === '$' && d === '(') || c === '`') {
      const close = c === '`' ? backquoteEnd(s, i) : closeOf(s, i + 1, '(', ')');
      const inner = c === '`' ? s.slice(i + 1, close) : s.slice(i + 2, close);
      // $(( ... )) is arithmetic, not a command.
      if (!inner.startsWith('(')) cur.nested.push({ script: inner, line });
      const raw = s.slice(i, close + 1);
      add(raw);
      line += count(raw, '\n');
      i = close + 1;
    } else if (c === '$' && d === '{') {
      const close = closeOf(s, i + 1, '{', '}');
      add(s.slice(i, close + 1));
      i = close + 1;
    } else if (c === '#' && !state.word) {
      const end = s.indexOf('\n', i);
      i = end === -1 ? s.length : end;
    } else if (c === '\n') {
      endCommand();
      line++;
      i++;
      for (const heredoc of pendingHeredocs) {
        const body: string[] = [];
        while (i < s.length) {
          const end = s.indexOf('\n', i);
          const stop = end === -1 ? s.length : end;
          const text = s.slice(i, stop);
          i = stop + 1;
          line++;
          if ((heredoc.strip ? text.replace(/^\t+/, '') : text) === heredoc.delimiter) break;
          body.push(text);
        }
        heredoc.into.push(body.join('\n'));
      }
      pendingHeredocs = [];
      cur.line = line;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
    } else if (c === ';') {
      endCommand();
      // ;; ;& ;;& end a case item: a pattern or esac comes next.
      const end = /^;;&|^;;|^;&/.exec(s.slice(i))?.[0];
      if (end && state.caseDepth > 0) state.pattern = true;
      i += end?.length ?? 1;
    } else if (state.test && (c === '&' || c === '|') && d === c) {
      // [[ a && b ]]: the test's own operator.
      add(c + d);
      endWord();
      i += 2;
    } else if (state.test && (c === '(' || c === ')')) {
      endWord();
      add(c);
      endWord();
      i++;
    } else if (
      c === '(' &&
      d === '(' &&
      !state.word &&
      cur.words.every((before) => RESERVED.has(before.value))
    ) {
      // (( ... )): arithmetic, not a command.
      const close = closeOf(s, i, '(', ')');
      line += count(s.slice(i, close), '\n');
      i = close + 1;
    } else if (c === '&') {
      if (d === '&') {
        endCommand();
        i += 2;
      } else if (d === '>' || /[<>]$/.test(state.word?.raw ?? '')) {
        // &>file, 2>&1, >&2: a redirection, not a separator.
        add(c);
        i++;
      } else {
        endCommand();
        i++;
      }
    } else if (c === '|') {
      if (d === '|') {
        endCommand();
        i += 2;
      } else {
        endCommand(true);
        i += d === '&' ? 2 : 1;
      }
    } else if (
      c === '(' &&
      /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=$/.test(state.word?.raw ?? '')
    ) {
      // An array, NAME=(a b c): its elements are words, not commands.
      const close = arrayEnd(s, i);
      const raw = s.slice(i, close + 1);
      add(raw);
      line += count(raw, '\n');
      i = close + 1;
    } else if (c === '(') {
      endWord();
      const header = /^\(\s*\)/.exec(s.slice(i))?.[0];
      const names = cur.words.map((word) => word.value);
      const name = names.length === 2 && names[0] === 'function' ? names[1] : names[0];
      if (
        header &&
        cur.nested.length === 0 &&
        (names.length === 1 || (names.length === 2 && names[0] === 'function')) &&
        FUNCTION_NAME.test(name ?? '')
      ) {
        // NAME() or function NAME(): a definition, not a command.
        state.fnHeader = name ?? null;
        cur = blank();
        line += count(header, '\n');
        i += header.length;
        cur.line = line;
        continue;
      }
      if (state.fnHeader !== null && cur.words.length === 0) {
        // NAME() ( ... ): the body runs in a subshell.
        state.frames.push({ name: state.fnHeader, depth: 0, paren: true });
        state.fnHeader = null;
      }
      endCommand();
      const top = state.frames.at(-1);
      if (top?.paren) top.depth++;
      i++;
    } else if (c === ')') {
      endCommand();
      const top = state.frames.at(-1);
      if (top?.paren && --top.depth === 0) state.frames.pop();
      i++;
    } else if (c === '<' && d === '<') {
      endWord();
      if (s.charAt(i + 2) === '<') {
        // A here-string: the next word is data on standard input.
        add('<<<');
        endWord();
        i += 3;
      } else {
        const strip = s.charAt(i + 2) === '-';
        state.heredocNext = { strip };
        i += strip ? 3 : 2;
      }
    } else {
      add(c);
      i++;
    }
  }
  endCommand();
  return commands;
}

/** A redirection; its target is the next word when it stands alone. */
const REDIRECTION = /^(?:\d+|&)?(?:>>?\|?|>&|<<<|<&|<>?)/;
const REDIRECTION_ALONE = /^(?:\d+|&)?(?:>>?\|?|>&|<<<|<&|<>?)$/;

/** How the shell can change a word's text: `splits` when it can make several words. */
function expansion(raw: string): { expands: boolean; splits: boolean } {
  let expands = false;
  let splits = false;
  let quoted = false;
  for (let j = 0; j < raw.length; j++) {
    const ch = raw.charAt(j);
    const next = raw.charAt(j + 1);
    if (ch === '\\') {
      j++;
    } else if (ch === "'" && !quoted) {
      j = singleQuoteEnd(raw, j);
    } else if (ch === '$' && next === "'" && !quoted) {
      j = ansiQuoteEnd(raw, j + 1);
    } else if (ch === '"') {
      quoted = !quoted;
    } else if ((ch === '$' && /[A-Za-z_{(@*#?!$0-9-]/.test(next)) || ch === '`') {
      expands = true;
      if (!quoted) splits = true;
      if (ch === '`') j = backquoteEnd(raw, j);
      else if (next === '{') j = closeOf(raw, j + 1, '{', '}');
      else if (next === '(') j = closeOf(raw, j + 1, '(', ')');
    } else if (!quoted && /[*?[]/.test(ch)) {
      // A pathname the shell may expand into several words.
      splits = true;
    } else if (!quoted && ch === '{' && /^\{[^{}\s]*(?:,|\.\.)[^{}\s]*\}/.test(raw.slice(j))) {
      // Brace expansion: {a,b} or {1..3}.
      splits = true;
    }
  }
  return { expands, splits };
}

/** Whether a word holds a command's output: $(...), $(<file) or `...`, not $((...)). */
function hasSubstitution(raw: string): boolean {
  let quoted = false;
  for (let j = 0; j < raw.length; j++) {
    const ch = raw.charAt(j);
    if (ch === '\\') j++;
    else if (ch === "'" && !quoted) j = singleQuoteEnd(raw, j);
    else if (ch === '$' && raw.charAt(j + 1) === "'" && !quoted) j = ansiQuoteEnd(raw, j + 1);
    else if (ch === '"') quoted = !quoted;
    else if (ch === '`') return true;
    else if (ch === '$' && raw.charAt(j + 1) === '(') {
      if (raw.charAt(j + 2) !== '(') return true;
      j = closeOf(raw, j + 1, '(', ')');
    }
  }
  return false;
}

/**
 * Whether a word holds what the census cannot see: a command's output, or a
 * variable assigned from one or read from a file or standard input.
 */
function readsUnseen(raw: string, unseen: ReadonlySet<string>): boolean {
  if (hasSubstitution(raw.replace(EXPRESSION, ''))) return true;
  for (const m of raw.replace(EXPRESSION, '').matchAll(SHELL_VARIABLE)) {
    if (unseen.has(m[1] ?? '')) return true;
  }
  return false;
}

/** Options of read and mapfile that take a value, and the one that names the array. */
const READ_VALUES: Record<string, string[]> = {
  read: ['-a', '-d', '-i', '-n', '-N', '-p', '-t', '-u'],
  mapfile: ['-d', '-n', '-O', '-s', '-u', '-C', '-c'],
  readarray: ['-d', '-n', '-O', '-s', '-u', '-C', '-c'],
};

/**
 * What a command assigns. A variable assigned from a secret is one too, and
 * so are $1 and on after set -- with one, and a for loop's variable over
 * one. A variable assigned from what the census cannot see (a command's
 * output, a line read from a file or standard input) is `unseen`. Returns
 * the names it assigned from a secret.
 */
function taint(words: Word[], secretVars: Set<string>, unseen: Set<string>): string[] {
  const assigned: string[] = [];
  const mark = (name: string, values: Word[], read = false) => {
    if (values.some((word) => usesSecret(word.raw, secretVars))) {
      secretVars.add(name);
      assigned.push(name);
    }
    if (read || values.some((word) => readsUnseen(word.raw, unseen))) unseen.add(name);
  };
  const at = words.findIndex((word) => !RESERVED.has(word.value));
  const head = at === -1 ? '' : (words[at]?.value ?? '');
  const rest = at === -1 ? [] : words.slice(at + 1);
  if (head === 'set') {
    // set -- a b: the parameters, which are not in the environment.
    const secret = rest.some((word) => usesSecret(word.raw, secretVars));
    const hidden = rest.some((word) => readsUnseen(word.raw, unseen));
    for (const name of POSITIONAL) {
      if (secret) secretVars.add(name);
      if (hidden) unseen.add(name);
    }
  }
  if (head === 'for' || head === 'select') {
    // for NAME in WORDS; or for NAME, which walks "$@".
    const name = rest[0]?.value ?? '';
    const list = rest[1]?.value === 'in' ? rest.slice(2) : [{ raw: '"$@"', value: '$@' }];
    if (ASSIGNMENT.test(`${name}=`)) mark(name, list);
  }
  const values = READ_VALUES[head];
  if (values) {
    // read NAME..., read -a NAME, mapfile NAME: what they read, the census cannot see.
    const names: string[] = [];
    for (let k = 0; k < rest.length; k++) {
      const arg = rest[k]?.value ?? '';
      if (REDIRECTION.test(arg)) {
        if (REDIRECTION_ALONE.test(arg)) k++;
      } else if (arg.startsWith('-') && arg.length > 1) {
        const option = arg.slice(0, 2);
        if (values.includes(option) && arg.length === 2) {
          k++;
          if (option === '-a') names.push(rest[k]?.value ?? '');
        } else if (option === '-a') names.push(arg.slice(2));
      } else {
        names.push(arg);
      }
    }
    if (names.length === 0) names.push(head === 'read' ? 'REPLY' : 'MAPFILE');
    for (const name of names) if (ASSIGNMENT.test(`${name}=`)) mark(name, rest, true);
  }
  if (head === 'printf' && rest[0]?.value === '-v') {
    // printf -v NAME FORMAT ARGS: NAME holds what it formats.
    mark(rest[1]?.value ?? '', rest.slice(2));
  }
  // NAME=value anywhere: before the command, after export, local or declare, or env's.
  for (const word of words) {
    const m = ASSIGNMENT.exec(word.raw);
    if (m?.[1]) mark(m[1], [{ raw: m[2] ?? '', value: m[2] ?? '' }]);
  }
  return assigned;
}

// ─── curl ──────────────────────────────────────────────────────────────────

/**
 * Long options that take a value. From `curl --help all` of curl 8.7.1, with
 * the later ones whose form is certain (ech, ip-tos, keepalive-cnt,
 * vlan-priority, ssl-sessions, upload-flags, sigalgs). help is read as a flag
 * (its category word, then, counts as a URL: stricter, never looser).
 */
const CURL_VALUE_OPTIONS = new Set([
  ...'abstract-unix-socket alt-svc aws-sigv4 cacert capath cert cert-type ciphers config connect-timeout connect-to continue-at cookie cookie-jar create-file-mode crlfile curves data data-ascii data-binary data-raw data-urlencode delegation dns-interface dns-ipv4-addr dns-ipv6-addr dns-servers doh-url dump-header egd-file engine etag-compare etag-save expect100-timeout form form-string ftp-account ftp-alternative-to-user ftp-method ftp-port ftp-ssl-ccc-mode happy-eyeballs-timeout-ms haproxy-clientip header hostpubmd5 hostpubsha256 hsts interface ipfs-gateway json keepalive-time key key-type krb libcurl limit-rate local-port login-options mail-auth mail-from mail-rcpt max-filesize max-redirs max-time netrc-file noproxy oauth2-bearer output output-dir parallel-max pass pinnedpubkey preproxy proto proto-default proto-redir proxy proxy-cacert proxy-capath proxy-cert proxy-cert-type proxy-ciphers proxy-crlfile proxy-header proxy-key proxy-key-type proxy-pass proxy-pinnedpubkey proxy-service-name proxy-tls13-ciphers proxy-tlsauthtype proxy-tlspassword proxy-tlsuser proxy-user proxy1.0 pubkey quote random-file range rate referer request request-target resolve retry retry-delay retry-max-time sasl-authzid service-name socks4 socks4a socks5 socks5-gssapi-service socks5-hostname speed-limit speed-time stderr telnet-option tftp-blksize time-cond tls-max tls13-ciphers tlsauthtype tlspassword tlsuser trace trace-ascii trace-config unix-socket upload-file url url-query user user-agent variable write-out'.split(
    ' ',
  ),
  ...'ech ip-tos keepalive-cnt vlan-priority ssl-sessions upload-flags sigalgs'.split(' '),
]);
/** Long options that take none, from the same sources. */
const CURL_FLAG_OPTIONS = new Set([
  ...'anyauth append basic ca-native cert-status compressed compressed-ssh create-dirs crlf digest disable disable-eprt disable-epsv disallow-username-in-url doh-cert-status doh-insecure fail fail-early fail-with-body false-start form-escape ftp-create-dirs ftp-pasv ftp-pret ftp-skip-pasv-ip ftp-ssl-ccc ftp-ssl-control get globoff haproxy-protocol head help http0.9 http1.0 http1.1 http2 http2-prior-knowledge http3 http3-only ignore-content-length include insecure ipv4 ipv6 junk-session-cookies list-only location location-trusted mail-rcpt-allowfails manual metalink negotiate netrc netrc-optional next no-alpn no-buffer no-clobber no-keepalive no-npn no-progress-meter no-sessionid ntlm ntlm-wb parallel parallel-immediate path-as-is post301 post302 post303 progress-bar proxy-anyauth proxy-basic proxy-ca-native proxy-digest proxy-http2 proxy-insecure proxy-negotiate proxy-ntlm proxy-ssl-allow-beast proxy-ssl-auto-client-cert proxy-tlsv1 proxytunnel raw remote-header-name remote-name remote-name-all remote-time remove-on-error retry-all-errors retry-connrefused sasl-ir show-error silent socks5-basic socks5-gssapi socks5-gssapi-nec ssl ssl-allow-beast ssl-auto-client-cert ssl-no-revoke ssl-reqd ssl-revoke-best-effort sslv2 sslv3 styled-output suppress-connect-headers tcp-fastopen tcp-nodelay tftp-no-options tlsv1 tlsv1.0 tlsv1.1 tlsv1.2 tlsv1.3 tr-encoding trace-ids trace-time use-ascii verbose version xattr'.split(
    ' ',
  ),
  ...'show-headers skip-existing dump-ca-embed tls-earlydata follow out-null'.split(' '),
]);
/** Short options, by their long name. */
const CURL_SHORT: Record<string, string> = {
  '#': 'progress-bar',
  '0': 'http1.0',
  '1': 'tlsv1',
  '2': 'sslv2',
  '3': 'sslv3',
  '4': 'ipv4',
  '6': 'ipv6',
  ':': 'next',
  A: 'user-agent',
  B: 'use-ascii',
  C: 'continue-at',
  D: 'dump-header',
  E: 'cert',
  F: 'form',
  G: 'get',
  H: 'header',
  I: 'head',
  J: 'remote-header-name',
  K: 'config',
  L: 'location',
  M: 'manual',
  N: 'no-buffer',
  O: 'remote-name',
  P: 'ftp-port',
  Q: 'quote',
  R: 'remote-time',
  S: 'show-error',
  T: 'upload-file',
  U: 'proxy-user',
  V: 'version',
  X: 'request',
  Y: 'speed-limit',
  Z: 'parallel',
  a: 'append',
  b: 'cookie',
  c: 'cookie-jar',
  d: 'data',
  e: 'referer',
  f: 'fail',
  g: 'globoff',
  h: 'help',
  i: 'include',
  j: 'junk-session-cookies',
  k: 'insecure',
  l: 'list-only',
  m: 'max-time',
  n: 'netrc',
  o: 'output',
  p: 'proxytunnel',
  q: 'disable',
  r: 'range',
  s: 'silent',
  t: 'telnet-option',
  u: 'user',
  v: 'verbose',
  w: 'write-out',
  x: 'proxy',
  y: 'speed-time',
  z: 'time-cond',
};
/** Options that send a credential of some kind. */
const CREDENTIAL_OPTIONS = new Set([
  'user',
  'proxy-user',
  'oauth2-bearer',
  'netrc',
  'netrc-file',
  'netrc-optional',
  'config',
  'cookie',
  'cert',
  'key',
  'pass',
  'proxy-cert',
  'proxy-key',
  'proxy-pass',
  'tlsuser',
  'tlspassword',
  'proxy-tlsuser',
  'proxy-tlspassword',
  'aws-sigv4',
  'login-options',
  'sasl-authzid',
  'krb',
  'delegation',
  'negotiate',
  'proxy-negotiate',
  'ntlm',
  'ntlm-wb',
  'proxy-ntlm',
]);
/** Options that print headers or a trace into the log, or the answer's headers into its output. */
const PRINTING_OPTIONS = new Set([
  'verbose',
  'include',
  'show-headers',
  'trace-config',
  'trace-ids',
  'trace-time',
]);
/** Options whose value is a file curl writes headers, cookies, a trace or the request to. */
const SIDE_OUTPUTS = new Set([
  'dump-header',
  'cookie-jar',
  'etag-save',
  'libcurl',
  'trace',
  'trace-ascii',
  'ssl-sessions',
]);
/** -w variables that hold no header, URL or answer. */
const SAFE_WRITE_OUT = new Set([
  ...'http_code response_code http_connect http_version exitcode method scheme content_type filename_effective local_ip local_port remote_ip remote_port num_certs num_connects num_headers num_redirects num_retries onerror proxy_ssl_verify_result proxy_used ssl_verify_result stderr stdout tls_earlydata urlnum conn_id xfer_id curl_version'.split(
    ' ',
  ),
  ...'size_download size_header size_request size_upload speed_download speed_upload'.split(' '),
  ...'time_appconnect time_connect time_namelookup time_posttransfer time_pretransfer time_queue time_redirect time_starttransfer time_total'.split(
    ' ',
  ),
]);
/** A curl URL glob, {a,b} or [1-3], unless escaped. */
const CURL_GLOB = /(?<!\\)[{[]/;

interface Transfers {
  outputs: string[];
  urls: Word[];
  globoff: boolean;
}

interface Curl {
  /** One per --next: each has its own outputs, URLs and --globoff. */
  segments: Transfers[];
  headers: string[];
  writeOuts: string[];
  sideOutputs: Array<{ option: string; target: string }>;
  variables: string[];
  /** What it sends from a file or standard input: --data @file, -T file, --url @file. */
  bodyFiles: string[];
  /** --url values that may name a file of URLs (--url @file): one transfer per line. */
  urlFiles: string[];
  /** Every other option, by its long name. */
  options: Set<string>;
  /** Options curl's manual does not list. */
  unknown: string[];
  /** "$@", "${ARGS[@]}" and the like: words the census cannot see. */
  lists: string[];
  /** The words that name where it writes (-o, -D, --trace, -w ...): nothing it sends. */
  targets: Word[];
}

/** Options whose value is where curl writes, or what it prints: no part of the request. */
const CURL_TARGETS = new Set([
  ...['output', 'output-dir', 'write-out', 'stderr', 'create-file-mode'],
  ...SIDE_OUTPUTS,
]);

/** An expansion into a list of words: $@, $*, ${NAME[@]}, ${NAME[*]}. */
const LIST_EXPANSION = /\$(?:[@*]|\{(?:[@*]|[!#]?[A-Za-z_][A-Za-z0-9_]*\[[@*]\][^}]*)\})/;

/**
 * Whether an option's value makes curl send what a file or standard input
 * holds (- is standard input): --data @file and its kin, -F name=@file,
 * name=<file or ;headers=@file, --data-urlencode and --url-query @file or
 * name@file, -T, --etag-compare, and --url @file (curl 8.13 and later read
 * the URLs from the file). `raw` is the word as written: a value that opens
 * with an expansion ("$BODY") may open with @ once the shell expands it.
 */
function readsFile(name: string, value: string, raw: string): boolean {
  const opensWithExpansion = (text: string) => /^[$`]/.test(text) && expansion(raw).expands;
  if (['data', 'data-ascii', 'data-binary', 'json', 'url'].includes(name)) {
    return value.startsWith('@') || opensWithExpansion(value);
  }
  if (name === 'data-urlencode' || name === 'url-query') {
    // --url-query +text is sent as it is written.
    if (name === 'url-query' && value.startsWith('+')) return false;
    // =text and name=text are text; @file and name@file read the file. The
    // first of = and @ decides, and an expansion before both may hold either.
    const first = /[=@$`]/.exec(value);
    return first?.[0] === '@' || (first !== null && opensWithExpansion(value.slice(first.index)));
  }
  if (name === 'form') {
    const content = value.slice(value.indexOf('=') + 1).replace(/^"/, '');
    return (
      /^[@<]/.test(content) ||
      opensWithExpansion(content) ||
      /;\s*headers\s*=\s*"?[@<$`]/.test(value)
    );
  }
  return name === 'upload-file' || name === 'etag-compare';
}

function readCurl(args: Word[]): Curl {
  const curl: Curl = {
    segments: [],
    headers: [],
    writeOuts: [],
    sideOutputs: [],
    variables: [],
    bodyFiles: [],
    urlFiles: [],
    options: new Set(),
    unknown: [],
    lists: [],
    targets: [],
  };
  let segment: Transfers = { outputs: [], urls: [], globoff: false };
  curl.segments.push(segment);
  const option = (name: string, value: string, word: Word) => {
    if (CURL_TARGETS.has(name)) curl.targets.push(word);
    if (name === 'output') segment.outputs.push(value);
    else if (name === 'url') segment.urls.push({ raw: word.raw, value });
    else if (name === 'write-out') curl.writeOuts.push(value);
    else if (name === 'header' || name === 'proxy-header') curl.headers.push(value);
    else if (name === 'variable') curl.variables.push(value);
    else if (SIDE_OUTPUTS.has(name)) curl.sideOutputs.push({ option: name, target: value });
    if (readsFile(name, value, word.raw)) {
      curl.bodyFiles.push(`--${name} ${value}`);
      if (name === 'url') curl.urlFiles.push(value);
    }
    curl.options.add(name);
  };
  const flag = (name: string, on: boolean) => {
    if (name === 'next') {
      segment = { outputs: [], urls: [], globoff: false };
      curl.segments.push(segment);
    } else if (name === 'globoff') {
      segment.globoff = on;
    } else if (on) {
      if (name === 'remote-name' || name === 'remote-name-all') {
        segment.outputs.push('(the remote name)');
      }
      curl.options.add(name);
    }
  };
  const blankWord: Word = { raw: '', value: '' };
  let urlsOnly = false;
  for (let k = 0; k < args.length; k++) {
    const word = args[k] ?? blankWord;
    const arg = word.value;
    if (LIST_EXPANSION.test(word.raw)) curl.lists.push(word.raw);
    if (REDIRECTION.test(arg)) {
      if (REDIRECTION_ALONE.test(arg)) k++;
    } else if (urlsOnly || !arg.startsWith('-') || arg === '-') {
      segment.urls.push(word);
    } else if (arg === '--') {
      urlsOnly = true;
    } else if (arg.startsWith('--')) {
      // --name value, or --name=value: split on the first '='.
      const eq = arg.indexOf('=');
      let name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      if (name.startsWith('expand-') && CURL_VALUE_OPTIONS.has(name.slice(7))) name = name.slice(7);
      if (CURL_VALUE_OPTIONS.has(name)) {
        const valueWord = inline === undefined ? (args[++k] ?? blankWord) : word;
        option(name, inline ?? valueWord.value, valueWord);
      } else if (inline === undefined && CURL_FLAG_OPTIONS.has(name)) {
        flag(name, true);
      } else if (
        inline === undefined &&
        name.startsWith('no-') &&
        CURL_FLAG_OPTIONS.has(name.slice(3))
      ) {
        flag(name.slice(3), false);
      } else {
        curl.unknown.push(arg);
      }
    } else {
      // -sSfL, -o file, -ofile.
      for (let p = 1; p < arg.length; p++) {
        const name = CURL_SHORT[arg.charAt(p)];
        if (name === undefined) {
          curl.unknown.push(`-${arg.charAt(p)}`);
        } else if (CURL_VALUE_OPTIONS.has(name)) {
          const attached = arg.slice(p + 1);
          const valueWord = attached === '' ? (args[++k] ?? blankWord) : word;
          option(name, attached === '' ? valueWord.value : attached, valueWord);
          break;
        } else {
          flag(name, true);
        }
      }
    }
  }
  return curl;
}

/** --variable %NAME imports an environment variable; NAME@file reads a file. */
function variableImportsSecret(spec: string, names: ReadonlySet<string>): boolean {
  const m = /^(%?)([A-Za-z_][A-Za-z0-9_]*)([@=]?)/.exec(spec);
  if (!m?.[2]) return true;
  if (m[3] === '@') return true;
  return m[1] === '%' && (names.has(m[2]) || SECRET_NAME.test(m[2]));
}

function sendsSecret(args: Word[], curl: Curl, names: ReadonlySet<string>): boolean {
  return (
    curl.headers.some((header) => AUTH_HEADER.test(header) || header.startsWith('@')) ||
    // What a file or standard input holds is not in the workflow, as with -H @file.
    curl.bodyFiles.length > 0 ||
    // Nor what an option the manual did not list sends (curl 8.22 added
    // --httpsig-key, which signs the request with a key), or what a list of
    // words holds ("${OPTS[@]}" may hold -u or --data @file).
    curl.unknown.length > 0 ||
    curl.lists.length > 0 ||
    [...curl.options].some((name) => CREDENTIAL_OPTIONS.has(name)) ||
    curl.variables.some((spec) => variableImportsSecret(spec, names)) ||
    args.some((word) => usesSecret(word.raw, names))
  );
}

/** A -w format that can print a header, a URL or the answer. */
function printingWriteOut(format: string): boolean {
  // @file or @-, or an expansion: a format the census cannot see.
  if (format.startsWith('@') || /[$`]/.test(format)) return true;
  for (const m of format.matchAll(/%(%|\{([^}]*)\}|([A-Za-z_]+)\{[^}]*\})/g)) {
    if (m[1] === '%' || m[3] === 'time') continue;
    if (m[2] !== undefined && SAFE_WRITE_OUT.has(m[2])) continue;
    return true;
  }
  return false;
}

/** Why the curl's answer, its headers or its URL would reach the log. */
function whyPrinted(curl: Curl, piped: boolean): string[] {
  const why: string[] = [];
  for (const option of curl.unknown) {
    why.push(`${option}: an option curl's manual does not list, so what it prints is unknown`);
  }
  for (const list of curl.lists) {
    why.push(`${list}: a list of words the census cannot see, which may hold options`);
  }
  const urls = curl.segments.reduce((total, segment) => total + segment.urls.length, 0);
  for (const [index, segment] of curl.segments.entries()) {
    // A curl with no URL word reads one from -K: it still needs its -o.
    const needed = Math.max(segment.urls.length, urls === 0 && index === 0 ? 1 : 0);
    if (segment.outputs.length < needed) why.push('an answer is printed (no -o /dev/null for it)');
    for (const output of segment.outputs) {
      if (output !== '/dev/null') why.push(`-o ${output}, not /dev/null`);
    }
    for (const url of segment.urls) {
      const { expands, splits } = expansion(url.raw);
      if (splits) {
        why.push(`URL may expand to several transfers: ${url.raw} (the shell can split it)`);
      } else if (!segment.globoff && (expands || CURL_GLOB.test(url.value))) {
        why.push(`URL may expand to several transfers: ${url.raw} (needs --globoff)`);
      }
    }
  }
  for (const file of curl.urlFiles) {
    // --globoff does not help: each line of the file is a transfer of its own.
    why.push(`--url ${file}: may read its URLs from a file, one transfer each (--url @file)`);
  }
  for (const name of curl.options) {
    if (PRINTING_OPTIONS.has(name)) why.push(`--${name}`);
    else if (name === 'output-dir') why.push('--output-dir: no -o stays /dev/null');
    else if (name === 'config') why.push('-K: options from a file the census cannot see');
  }
  for (const { option, target } of curl.sideOutputs) {
    if (target !== '/dev/null') why.push(`--${option} ${target}, not /dev/null`);
  }
  for (const format of curl.writeOuts) {
    if (printingWriteOut(format)) why.push(`--write-out ${format}`);
  }
  if (piped) why.push('its output is piped into another command');
  return [...new Set(why)];
}

// ─── The census ────────────────────────────────────────────────────────────

interface Io {
  /** A repository-relative file's text, or null when there is none. */
  read(path: string): string | null;
  /** The directories directly inside a repository-relative directory. */
  dirs(path: string): string[];
  /** The files directly inside a repository-relative directory. */
  files(path: string): string[];
}

interface CurlFound {
  where: string;
  command: string;
  sendsSecret: boolean;
  prints: string[];
}

/** Something a workflow runs that the census cannot read. */
interface Unresolved {
  where: string;
  /** The workflow, script or package.json script it is in. */
  file: string;
  command: string;
  why: string;
  /**
   * The secrets in its environment: the names env: maps or a step writes
   * from one, the names its shell assigns or exports from one, and the
   * secret expressions in its own step's script.
   */
  secrets: string[];
  /** Every secret its job uses, in any step: one step can leave a secret on disk for another. */
  jobSecrets: string[];
  /** The repository files it runs, each with a hash of its text. */
  runs: Record<string, string>;
  /** The calls that passed it arguments: of the script or function it is in, and theirs. */
  calls: string[];
}

interface Census {
  curls: CurlFound[];
  /** Every script the census read, besides the workflows. */
  scripts: string[];
  unresolved: Unresolved[];
}

interface Ctx {
  out: Census;
  io: Io;
  /** Names that hold a secret anywhere: what the workflows map or write from one. */
  names: Set<string>;
  /** The secrets in the environment of the run block being read, and those in its script. */
  env: string[];
  /** The secrets its job uses anywhere. */
  jobSecrets: string[];
  /** Names a step writes to $GITHUB_ENV or $GITHUB_OUTPUT from a secret. */
  written: Set<string>;
}

/** Where the shell got a function: the script that defines it. */
interface FunctionHome {
  script: string;
  src: Source;
}

/** One shell process: the scripts it runs itself (source, eval, a trap) share it. */
interface Shell {
  /** Its functions: its own scripts', and those of the files they sourced. */
  functions: Map<string, FunctionHome>;
  /** The function bodies already read for a call, by what the call gave them. */
  reread: Set<string>;
}

interface Scope {
  /** The names above, plus what this script assigned from one. */
  secretVars: Set<string>;
  /** Variables that hold what the census cannot see: a command's output, a file's line. */
  unseen: Set<string>;
  /** The names this shell, or one that started it, assigned or exported from a secret. */
  envSecrets: Set<string>;
  /** The calls that passed this script or function arguments, outermost first. */
  calls: string[];
  /** The repository files those calls name, each with a hash of its text. */
  callRuns: Record<string, string>;
  cwd: string;
  depth: number;
  shell: Shell;
}

/** A run block's scope: the names that hold a secret anywhere, and nothing else yet. */
function blockScope(names: ReadonlySet<string>, cwd: string): Scope {
  return {
    secretVars: new Set(names),
    unseen: new Set(),
    envSecrets: new Set(),
    calls: [],
    callRuns: {},
    cwd,
    depth: 0,
    shell: { functions: new Map(), reread: new Set() },
  };
}

/**
 * A new shell process (bash x.sh, bash -c, a package.json script, a
 * substitution). It starts with this shell's functions, as `export -f` would
 * give them to it, and what it defines stays its own.
 */
function newShell(scope: Scope): Scope {
  return {
    ...scope,
    shell: { functions: new Map(scope.shell.functions), reread: new Set(scope.shell.reread) },
  };
}

/** A short hash of a file's text, to tell that it changed. */
function fileHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
}

interface Source {
  file: string;
  /** Where the command on line `n` of the script is. */
  where(n: number): string;
}

const fileSource = (file: string, first = 1): Source => ({
  file,
  where: (n) => `${file}:${first + n - 1}`,
});
const fixedSource = (file: string, where: string): Source => ({ file, where: () => where });

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'mksh']);
/** Programs that run code the census cannot read. */
const RUNNER = new RegExp(
  `^(?:${[
    // Interpreters.
    'node(?:js)?|deno|bun|tsx|ts-node|vite-node|babel-node|(?:python|pypy)[\\d.]*|ruby[\\d.]*',
    'perl[\\d.]*|php[\\d.]*|lua[\\d.]*|Rscript|pwsh|powershell|osascript|expect|tclsh',
    // Test runners: a test can call a server, and a failed assertion prints what came back.
    'vitest|jest|playwright|mocha|cypress|ava|jasmine|karma|tap|uvu|pytest|nyc|c8|bats',
    'wdio|testcafe|codeceptjs|cucumber-js|newman|detox|maestro|rspec|phpunit|tox|nox',
    // Load-test runners: each sends the requests its script describes and prints a summary.
    'k6|artillery|locust|hurl',
    // Task runners and fan-outs.
    'g?make|just|task|mage|rake|gradlew?|mvn|ant|bazel|nx|lerna|rush|npm-run-all|run-[sp]',
    'concurrently',
    // Programs that run another command, here or elsewhere.
    'xargs|parallel|watch|flock|script|ssh|docker|podman|kubectl|su|runuser|chroot|nsenter',
    'unshare|systemd-run|firejail|caffeinate|strace|ltrace|valgrind|gdb',
  ].join('|')})$`,
);
/** Toolchains whose subcommand runs a program or its tests: go test, cargo run, xcodebuild test. */
const RUNNER_SUBCOMMANDS: Record<string, string[]> = {
  go: ['test', 'run', 'generate'],
  cargo: ['test', 'run', 'bench', 'nextest'],
  dotnet: ['test', 'run'],
  swift: ['test', 'run'],
  // An action, wherever it stands among the options.
  xcodebuild: ['test', 'test-without-building'],
};

/** Whether a program runs code the census cannot read (RUNNER, or a runner subcommand). */
function isRunner(name: string, args: Word[]): boolean {
  if (RUNNER.test(name)) return true;
  const subcommands = RUNNER_SUBCOMMANDS[name];
  if (!subcommands) return false;
  if (name === 'xcodebuild') return args.some((word) => subcommands.includes(word.value));
  // The first word that is not an option (go -C dir test: -C takes the next word).
  for (let k = 0; k < args.length; k++) {
    const arg = args[k]?.value ?? '';
    if (arg === '-C') k++;
    else if (!arg.startsWith('-')) return subcommands.includes(arg);
  }
  return false;
}

/**
 * The files a runner reads by itself, where it runs (`-f` and the like name
 * another): a Makefile's recipes, the package.json scripts run-s runs.
 */
const RUNNER_INPUTS: Record<string, { files: string[]; options: string[]; up?: boolean }> = {
  make: {
    files: ['GNUmakefile', 'makefile', 'Makefile'],
    options: ['-f', '--file', '--makefile'],
  },
  just: { files: ['justfile', 'Justfile', '.justfile'], options: ['-f', '--justfile'], up: true },
  task: {
    files: ['Taskfile.yml', 'taskfile.yml', 'Taskfile.yaml', 'taskfile.yaml'].flatMap((file) => [
      file,
      file.replace('.y', '.dist.y'),
    ]),
    options: ['-t', '--taskfile'],
    up: true,
  },
  rake: {
    files: ['Rakefile', 'rakefile', 'Rakefile.rb', 'rakefile.rb'],
    options: ['-f'],
    up: true,
  },
  gradle: {
    files: ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'],
    options: ['-b', '--build-file'],
  },
  mvn: { files: ['pom.xml'], options: ['-f', '--file'] },
  ant: { files: ['build.xml'], options: ['-f', '-file', '-buildfile'] },
  mage: { files: ['magefile.go'], options: [] },
  nx: { files: ['nx.json', 'project.json', 'package.json'], options: [] },
  lerna: { files: ['lerna.json', 'package.json'], options: [] },
  rush: { files: ['rush.json'], options: [] },
  'npm-run-all': { files: ['package.json'], options: [] },
  concurrently: { files: ['package.json'], options: [] },
  tox: { files: ['tox.ini', 'pyproject.toml', 'setup.cfg'], options: ['-c'] },
  nox: { files: ['noxfile.py'], options: ['-f', '--noxfile'] },
  locust: { files: ['locustfile.py'], options: ['-f', '--locustfile'] },
};
for (const [alias, name] of [
  ['gmake', 'make'],
  ['gradlew', 'gradle'],
  ['run-s', 'npm-run-all'],
  ['run-p', 'npm-run-all'],
] as const) {
  const inputs = RUNNER_INPUTS[name];
  if (inputs) RUNNER_INPUTS[alias] = inputs;
}

const HTTP_CLIENTS = new Set(['wget', 'http', 'https', 'httpie', 'xh', 'xhs', 'aria2c', 'curlie']);
/** Database and raw network clients: each prints what the server answers, by design. */
const SERVER_CLIENTS = new Set([
  ...['psql', 'mysql', 'mariadb', 'mongosh', 'mongo', 'redis-cli', 'sqlcmd', 'cqlsh'],
  // Dump, export and test clients print what the server holds too (pg_dump with no -f).
  ...['pg_dump', 'pg_dumpall', 'pg_prove', 'pgcli', 'mycli', 'mysqldump', 'mongodump'],
  'mongoexport',
  ...['nc', 'ncat', 'netcat', 'socat', 'telnet', 'websocat', 'grpcurl'],
]);
/**
 * Shell builtins and keywords: the shell runs its own, never a file PATH
 * finds, so no repository file of the name can stand in for one.
 */
const BUILTINS = new Set([
  ...[':', '.', '[', '[[', 'alias', 'bg', 'bind', 'break', 'builtin', 'caller', 'cd'],
  ...['command', 'compgen', 'complete', 'compopt', 'continue', 'declare', 'dirs', 'disown'],
  ...['echo', 'enable', 'eval', 'exec', 'exit', 'export', 'false', 'fc', 'fg', 'getopts'],
  ...['hash', 'help', 'history', 'jobs', 'kill', 'let', 'local', 'logout', 'mapfile', 'popd'],
  ...['printf', 'pushd', 'pwd', 'read', 'readarray', 'readonly', 'return', 'set', 'shift'],
  ...['shopt', 'source', 'suspend', 'test', 'times', 'trap', 'true', 'type', 'typeset'],
  ...['ulimit', 'umask', 'unalias', 'unset', 'wait'],
  ...['if', 'then', 'else', 'elif', 'fi', 'case', 'esac', 'for', 'select', 'while', 'until'],
  ...['do', 'done', 'in', 'function', 'time', '{', '}', '!', ']]', 'coproc'],
]);
/**
 * Variables that decide what a bare name runs (PATH), or which config file
 * curl reads by itself ($CURL_HOME/.curlrc, $XDG_CONFIG_HOME/curlrc,
 * ~/.curlrc): a change to one is unresolved, for this reason.
 */
const LOOKUP_VARIABLES = new Map([
  ['PATH', 'which decides the file a bare name runs'],
  ['HOME', 'where curl finds the .curlrc it reads by itself'],
  ['CURL_HOME', 'where curl finds the .curlrc it reads by itself'],
  ['XDG_CONFIG_HOME', 'where curl finds the curlrc it reads by itself'],
]);
/** Words before the command itself that take no option. */
const KEYWORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '!',
  '{',
  '}',
  'coproc',
  'builtin',
]);

interface Wrapper {
  /** Options that take a value: the next word, `=value`, or attached to a short one. */
  values: string[];
  /** Options that take none. */
  flags: string[];
  /** Words it reads before the command: timeout's duration. */
  operands?: number;
  /** Options after which no command runs: command -v. */
  stops?: string[];
}
/** Programs that run the command after their own options. */
const WRAPPERS: Record<string, Wrapper> = {
  time: { values: [], flags: ['-p'] },
  nohup: { values: [], flags: [] },
  exec: { values: ['-a'], flags: ['-c', '-l'] },
  command: { values: [], flags: ['-p'], stops: ['-v', '-V'] },
  env: {
    values: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P'],
    flags: ['-', '-i', '--ignore-environment', '-0', '--null', '-v', '--debug'],
  },
  sudo: {
    values: [
      ...['-u', '--user', '-g', '--group', '-C', '--close-from', '-D', '--chdir', '-h', '--host'],
      ...['-p', '--prompt', '-r', '--role', '-t', '--type', '-T', '--command-timeout'],
      ...['-U', '--other-user', '-R', '--chroot'],
    ],
    flags: [
      ...['-A', '--askpass', '-b', '--background', '-B', '--bell', '-E', '--preserve-env'],
      ...['-H', '--set-home', '-i', '--login', '-k', '--reset-timestamp', '-n'],
      ...['--non-interactive', '-N', '--no-update', '-P', '--preserve-groups', '-S'],
      ...['--stdin', '-s', '--shell'],
    ],
    stops: ['-l', '--list', '-v', '--validate', '-V', '--version', '-K', '--remove-timestamp'],
  },
  doas: { values: ['-u', '-C'], flags: ['-n', '-s', '-L'] },
  timeout: {
    values: ['-s', '--signal', '-k', '--kill-after'],
    flags: ['--preserve-status', '--foreground', '-v', '--verbose', '-f', '-p'],
    operands: 1,
  },
  nice: { values: ['-n', '--adjustment'], flags: [] },
  ionice: { values: ['-c', '--class', '-n', '--classdata'], flags: ['-t', '--ignore'] },
  stdbuf: { values: ['-i', '--input', '-o', '--output', '-e', '--error'], flags: [] },
  setsid: { values: [], flags: ['-c', '--ctty', '-f', '--fork', '-w', '--wait'] },
  chronic: { values: [], flags: ['-e', '-v'] },
  unbuffer: { values: [], flags: ['-p'] },
};
const MAX_DEPTH = 8;

function noteScript(out: Census, name: string): void {
  if (!out.scripts.includes(name)) out.scripts.push(name);
}

function text(words: Word[]): string {
  return words.map((word) => word.raw).join(' ');
}

/**
 * Something the census cannot read, with what a reading by hand relies on:
 * the secrets in its environment (its step's, and what its shell assigned
 * or exported from one), its job's, the files it runs, and the calls that
 * passed it arguments and the files they name.
 */
function cannotRead(
  ctx: Ctx,
  scope: Scope | undefined,
  src: Source,
  where: string,
  command: string,
  why: string,
  runs: Record<string, string> = {},
): void {
  ctx.out.unresolved.push({
    where,
    file: src.file,
    command,
    why,
    secrets: [...new Set([...ctx.env, ...(scope?.envSecrets ?? [])])].sort(),
    jobSecrets: [...ctx.jobSecrets],
    runs: { ...scope?.callRuns, ...runs },
    calls: [...(scope?.calls ?? [])],
  });
}

/**
 * The test files `node --test` finds when it is given none, by node's own
 * patterns: *.test.js, *-test.js, *_test.js, test-*.js, test.js and anything
 * under a test/ directory, as .js, .cjs or .mjs, and as .ts, .cts or .mts.
 */
function nodeTestFiles(cwd: string, io: Io): string[] {
  const found: string[] = [];
  const visit = (dir: string, inTest: boolean, level: number) => {
    for (const name of io.files(dir)) {
      const isTest =
        /\.[cm]?[jt]s$/.test(name) &&
        (inTest || /^(?:.*[.\-_]test|test-.*|test)\.[cm]?[jt]s$/.test(name));
      if (isTest) found.push(posix.join(dir, name));
    }
    if (level >= MAX_DEPTH) return;
    for (const name of io.dirs(dir))
      visit(posix.join(dir, name), inTest || name === 'test', level + 1);
  };
  visit(cwd, false, 0);
  return found;
}

/** A relative import in JavaScript or TypeScript: from '...', import '...', import(...), require(...). */
const JS_IMPORT = /\b(?:from|import|require)\s*\(?\s*['"](\.{1,2}\/[^'"\n]+)['"]/g;
/** A Python import: import a.b, c (and its modules). */
const PY_IMPORT =
  /^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm;
/** A Python import: from .a.b import c, d. */
const PY_FROM = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+\(?[ \t]*([\w \t,]+)/gm;

/**
 * The repository files a file imports: a relative JavaScript or TypeScript
 * import, or a Python module found beside the script (Python puts the
 * script's own directory first on its path) or relative to the file.
 */
function localImports(path: string, text: string, io: Io): string[] {
  const dir = posix.dirname(path);
  const first = (candidates: string[]) => candidates.find((file) => io.read(file) !== null);
  const found: Array<string | undefined> = [];
  if (/\.[cm]?[jt]sx?$/.test(path)) {
    for (const m of text.matchAll(JS_IMPORT)) {
      const base = posix.join(dir, m[1] ?? '');
      const endings = ['', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'];
      found.push(
        first([...endings.map((end) => base + end), `${base}/index.js`, `${base}/index.ts`]),
      );
    }
  } else if (/\.py$/.test(path)) {
    const pyModule = (base: string, name: string) =>
      first([
        `${posix.join(base, ...name.split('.'))}.py`,
        posix.join(base, ...name.split('.'), '__init__.py'),
      ]);
    for (const m of text.matchAll(PY_IMPORT)) {
      for (const name of (m[1] ?? '').split(','))
        found.push(pyModule(dir, name.trim().split(/\s+/)[0] ?? ''));
    }
    for (const m of text.matchAll(PY_FROM)) {
      let base = dir;
      for (let up = 1; up < (m[1] ?? '').length; up++) base = posix.dirname(base);
      const from = m[2] ?? '';
      if (from !== '') found.push(pyModule(base, from));
      // from x import y: y may be a module of x.
      for (const name of (m[3] ?? '').split(',')) {
        const word = name.trim().split(/\s+/)[0] ?? '';
        if (word !== '')
          found.push(pyModule(from === '' ? base : posix.join(base, ...from.split('.')), word));
      }
    }
  }
  return found.filter((file): file is string => file !== undefined && file !== path);
}

/** Each file with a hash of its text, and what it imports from the repository, to the depth limit. */
function hashed(paths: string[], io: Io): Record<string, string> {
  const runs = new Map<string, string>();
  for (let level = 0, next = paths; level <= MAX_DEPTH && next.length > 0; level++) {
    const imported: string[] = [];
    for (const path of next) {
      if (runs.has(path)) continue;
      const text = io.read(path) ?? '';
      runs.set(path, fileHash(text));
      imported.push(...localImports(path, text, io));
    }
    next = imported;
  }
  return Object.fromEntries([...runs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** node options whose value is the next word: a file it loads, or no file at all. */
const NODE_VALUES = new Set([
  ...['--import', '-r', '--require', '--loader', '--experimental-loader', '--env-file'],
  ...['--env-file-if-exists', '-e', '--eval', '-p', '--print', '--input-type', '-C'],
  ...['--conditions', '--test-reporter', '--test-reporter-destination', '--test-name-pattern'],
  ...['--test-skip-pattern', '--test-concurrency', '--test-shard', '--test-timeout'],
  ...['--test-global-setup', '--watch-path', '--experimental-config-file', '--title'],
]);
/** python options whose value is the next word: -m names a module, -c is code. */
const PYTHON_VALUES = new Set(['-m', '-c', '-W', '-X', '--check-hash-based-pycs']);

/** The module `python -m a.b` runs: a/b.py, or the package's __main__.py, from where it runs. */
function pythonModule(module: string, scope: Scope, io: Io): string[] {
  const path = module.split('.').join('/');
  const found = [`${path}.py`, `${path}/__main__.py`, `${path}/__init__.py`]
    .map((file) => findFile(file, scope, io))
    .filter((file): file is string => file !== undefined);
  return found;
}

/** The files a runner reads by itself (RUNNER_INPUTS), where it runs or the option names. */
function runnerInputs(name: string, args: Word[], scope: Scope, io: Io): string[] {
  const inputs = RUNNER_INPUTS[name];
  if (!inputs) return [];
  let dir = scope.cwd;
  const named: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const [option, inline] = splitOption(args[k]?.value ?? '');
    // make -C dir: the directory it runs in.
    if ((option === '-C' || option === '--directory') && name.endsWith('make')) {
      dir = posix.join(dir, inline ?? args[++k]?.value ?? '');
    } else if (inputs.options.includes(option)) {
      named.push(inline ?? args[++k]?.value ?? '');
    } else {
      const attached = inputs.options.find((o) => /^-\w$/.test(o) && option.startsWith(o));
      if (attached && option.length > 2) named.push(option.slice(2));
    }
  }
  const found: string[] = [];
  const at = { ...scope, cwd: dir };
  for (const file of named) {
    const path = findFile(file, at, io);
    if (path !== undefined) found.push(path);
  }
  // Its own file, here, or (just, task and rake) in a directory above.
  for (let up = dir; named.length === 0; up = posix.dirname(up)) {
    for (const file of inputs.files) {
      const path = posix.join(up, file);
      if (io.read(path) !== null) found.push(path);
    }
    if (!inputs.up || up === '.' || up === '/' || up === '') break;
  }
  // A Makefile's include lines, as written.
  for (const path of [...found]) {
    if (!name.endsWith('make')) break;
    for (const m of (io.read(path) ?? '').matchAll(/^[ \t]*-?s?include[ \t]+(.+)$/gm)) {
      for (const file of (m[1] ?? '').trim().split(/\s+/)) {
        const included = findFile(file, at, io);
        if (included !== undefined) found.push(included);
      }
    }
  }
  return found;
}

/**
 * The repository files an interpreter, a runner or a client runs or reads,
 * each with a hash of its text: the files its words name (an option's own
 * value too: --file=x, -fx), the module python -m runs, the test files
 * `node --test` finds when it is given none (the value of --import or the
 * like is not one), the files a runner reads by itself (a Makefile, the
 * package.json run-s reads), and what they import from the repository.
 */
function filesRun(name: string, args: Word[], scope: Scope, io: Io): Record<string, string> {
  const node = /^node(?:js)?$/.test(name);
  const python = /^(?:python|pypy)[\d.]*$/.test(name);
  const paths: string[] = [];
  /** Files named as operands, not as an option's value: what node --test is given. */
  let operands = 0;
  const add = (file: string | undefined) => {
    if (file !== undefined) paths.push(file);
    return file !== undefined;
  };
  for (let k = 0; k < args.length; k++) {
    const value = args[k]?.value ?? '';
    if (!value.startsWith('-') || value === '-') {
      if (add(findFile(value, scope, io))) operands++;
      continue;
    }
    const [option, inline] = splitOption(value);
    if (python && option.startsWith('-m')) {
      // python -m a.b, or -ma.b: the module, from where it runs.
      const dotted = option === '-m' ? (args[++k]?.value ?? '') : option.slice(2);
      paths.push(...pythonModule(dotted, scope, io));
    } else if (inline !== undefined) {
      add(findFile(inline, scope, io));
    } else if ((node && NODE_VALUES.has(option)) || (python && PYTHON_VALUES.has(option))) {
      add(findFile(args[++k]?.value ?? '', scope, io));
    } else if (!option.startsWith('--') && option.length > 2) {
      // -fx: a short option's value attached to it, when it names a file.
      add(findFile(option.slice(2), scope, io));
    }
  }
  if (node && operands === 0 && args.some((w) => w.value === '--test')) {
    paths.push(...nodeTestFiles(scope.cwd, io));
  }
  paths.push(...runnerInputs(name, args, scope, io));
  return hashed(paths, io);
}

/** False, and unresolved, past the depth limit. */
function deepEnough(ctx: Ctx, scope: Scope, src: Source, where: string, command: string): boolean {
  if (scope.depth <= MAX_DEPTH) return true;
  cannotRead(ctx, scope, src, where, command, `the census stops ${MAX_DEPTH} calls deep`);
  return false;
}

/**
 * A script or function called with arguments: a secret among them makes $1,
 * $@ and the rest secrets (what the census cannot see, unseen), and the call
 * is recorded on everything inside that the census cannot read, with the
 * files its words name, so a changed call opens it again.
 */
function withCall(scope: Scope, call: string, args: Word[], io: Io): Scope {
  if (args.length === 0) return scope;
  const secret = args.some((word) => usesSecret(word.raw, scope.secretVars));
  const hidden = args.some((word) => readsUnseen(word.raw, scope.unseen));
  return {
    ...scope,
    secretVars: secret ? new Set([...scope.secretVars, ...POSITIONAL]) : scope.secretVars,
    unseen: hidden ? new Set([...scope.unseen, ...POSITIONAL]) : scope.unseen,
    calls: scope.calls.includes(call) ? scope.calls : [...scope.calls, call],
    callRuns: { ...scope.callRuns, ...filesRun('', args, scope, io) },
  };
}

/** `--name=value` as [name, value], or [word, undefined]. */
function splitOption(word: string): [string, string | undefined] {
  const eq = word.startsWith('--') ? word.indexOf('=') : -1;
  return eq === -1 ? [word, undefined] : [word.slice(0, eq), word.slice(eq + 1)];
}

/**
 * The command's own words: keywords, assignments, redirections and wrappers
 * before it removed. Null when a wrapper has an option the census cannot read.
 */
function unwrap(words: Word[], cannot: (why: string) => void): Word[] | null {
  let rest = words;
  let k = 0;
  while (k < rest.length) {
    const word = rest[k] ?? { raw: '', value: '' };
    if (KEYWORDS.has(word.value) || ASSIGNMENT.test(word.raw)) {
      k++;
      continue;
    }
    if (word.value === 'function' && k + 1 < rest.length) {
      // function NAME { ...: the body's first command follows.
      k += 2;
      continue;
    }
    if (REDIRECTION.test(word.value)) {
      k += REDIRECTION_ALONE.test(word.value) ? 2 : 1;
      continue;
    }
    // /usr/bin/env and /usr/bin/sudo are env and sudo.
    const name = word.value.startsWith('/') ? (word.value.split('/').pop() ?? '') : word.value;
    const wrapper = WRAPPERS[name];
    if (!wrapper) break;
    k++;
    for (; k < rest.length; k++) {
      const arg = rest[k]?.value ?? '';
      if (arg === '--') {
        k++;
        break;
      }
      if (!arg.startsWith('-') || (arg === '-' && !wrapper.flags.includes('-'))) break;
      if (wrapper.stops?.includes(arg)) return [];
      const [option, inline] = splitOption(arg);
      if (wrapper.values.includes(option)) {
        const value = inline ?? rest[++k]?.value ?? '';
        if (option === '-S' || option === '--split-string') {
          // env -S 'a b': the string's words are env's next arguments, then the rest.
          rest = [...(parseShell(value)[0]?.words ?? []), ...rest.slice(k + 1)];
          k = -1;
        }
      } else if (wrapper.flags.includes(option) || (name === 'nice' && /^-\d+$/.test(arg))) {
        // A flag, or nice's -10.
      } else if (!arg.startsWith('--')) {
        // A group of short options: -nE, -uroot.
        let ok = true;
        for (let p = 1; p < arg.length && ok; p++) {
          const short = `-${arg.charAt(p)}`;
          if (wrapper.stops?.includes(short)) return [];
          if (wrapper.values.includes(short)) {
            if (p === arg.length - 1) k++;
            break;
          }
          ok = wrapper.flags.includes(short);
        }
        if (!ok) {
          cannot(`${name} ${arg}: an option the census cannot read`);
          return null;
        }
      } else {
        cannot(`${name} ${arg}: an option the census cannot read`);
        return null;
      }
    }
    k += wrapper.operands ?? 0;
  }
  return rest.slice(k);
}

/** Function names a script defines: name() { ... } or function name { ... }. */
function functionNames(script: string): Set<string> {
  const names = new Set<string>();
  for (const m of script.matchAll(/(?:^|[\s;&|{(])(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)/g)) {
    if (m[1]) names.add(m[1]);
  }
  for (const m of script.matchAll(/\bfunction\s+([A-Za-z_][\w-]*)/g)) {
    if (m[1]) names.add(m[1]);
  }
  return names;
}

/** A line written to $GITHUB_ENV or $GITHUB_OUTPUT with a secret makes its name one. */
function taintGithubFiles(command: Command, secretVars: ReadonlySet<string>, ctx: Ctx): boolean {
  const lines = [
    ...command.words.map((word) => word.raw),
    ...command.heredocs.flatMap((body) => body.split('\n')),
  ];
  const secret = lines.some((line) => usesSecret(line, secretVars));
  for (const line of lines) {
    // NAME=value, or NAME<<DELIMITER for a value over several lines.
    const m = /^["']?([A-Za-z_][\w-]*)(=|<<)/.exec(line);
    if (m?.[1] && (m[2] === '<<' ? secret : usesSecret(line, secretVars))) {
      ctx.names.add(m[1]);
      ctx.written.add(m[1]);
    }
  }
  return secret && lines.some((line) => /\bGITHUB_(?:ENV|OUTPUT)\b/.test(line));
}

/** Each script parsed once: a function's body is read again for each call. */
const PARSED = new Map<string, Command[]>();
function parsed(script: string): Command[] {
  let commands = PARSED.get(script);
  if (commands === undefined) {
    commands = parseShell(script);
    PARSED.set(script, commands);
  }
  return commands;
}

/**
 * Reads a script's commands. `only` reads the body of that function alone,
 * for a call. `share` is for a script the same shell runs (source, eval, a
 * trap): what it assigns, the caller sees.
 */
function walk(
  script: string,
  src: Source,
  scope: Scope,
  ctx: Ctx,
  mode: { only?: string; share?: boolean } = {},
): void {
  // The shell can call what this script defines from here on, and so can a
  // script that sourced this one: they are the same shell.
  if (mode.only === undefined) {
    for (const name of functionNames(script)) scope.shell.functions.set(name, { script, src });
  }
  const writesGithubFiles = /\bGITHUB_(?:ENV|OUTPUT)\b/.test(script);
  const secretVars = mode.share ? scope.secretVars : new Set(scope.secretVars);
  const unseen = mode.share ? scope.unseen : new Set(scope.unseen);
  const envSecrets = mode.share ? scope.envSecrets : new Set(scope.envSecrets);
  let secretToGithubFile = false;
  const multiline: string[] = [];
  for (const command of parsed(script)) {
    if (mode.only !== undefined && !command.fn.includes(mode.only)) continue;
    for (const name of taint(command.words, secretVars, unseen)) envSecrets.add(name);
    if (writesGithubFiles) {
      secretToGithubFile = taintGithubFiles(command, secretVars, ctx) || secretToGithubFile;
      for (const word of command.words) {
        const m = /^["']?([A-Za-z_][\w-]*)<</.exec(word.raw);
        if (m?.[1]) multiline.push(m[1]);
      }
    }
    const where = src.where(command.line);
    const inner: Scope = { ...scope, secretVars, unseen, envSecrets, depth: scope.depth + 1 };
    for (const nested of command.nested) {
      const at = src.where(nested.line);
      if (!deepEnough(ctx, inner, src, at, `$(${nested.script.trim()})`)) continue;
      walk(nested.script, fixedSource(src.file, at), newShell(inner), ctx);
    }
    lookupChanges(command, src, where, inner, ctx);
    const words = dispatch(command.words, command, src, where, inner, ctx);
    const name = words?.[0]?.value ?? '';
    const home = name.includes('/') ? undefined : scope.shell.functions.get(name);
    if (home && words) callFunction(name, home, words, src, where, inner, ctx);
  }
  // NAME<<EOF, then the value written by later commands.
  if (secretToGithubFile) {
    for (const name of multiline) {
      ctx.names.add(name);
      ctx.written.add(name);
    }
  }
}

/**
 * A call of a function the shell knows: its body runs now, with the
 * variables as they stand here (a global assigned from a secret after the
 * definition is one by now), its parameters from the call, and the call
 * recorded on what the census cannot read inside. Each body is read once per
 * shell for the same variables and call.
 */
function callFunction(
  name: string,
  home: FunctionHome,
  words: Word[],
  src: Source,
  where: string,
  scope: Scope,
  ctx: Ctx,
): void {
  const called = withCall(scope, text(words), words.slice(1), ctx.io);
  const body: Scope = {
    ...called,
    secretVars: new Set(called.secretVars),
    unseen: new Set(called.unseen),
    envSecrets: new Set(called.envSecrets),
  };
  const key = [
    home.src.where(1),
    name,
    [...body.secretVars].sort().join(' '),
    [...body.unseen].sort().join(' '),
    [...body.envSecrets].sort().join(' '),
    ...body.calls,
  ].join('\n');
  if (scope.shell.reread.has(key)) return;
  scope.shell.reread.add(key);
  if (deepEnough(ctx, body, src, where, text(words))) {
    walk(home.script, home.src, body, ctx, { only: name });
  }
}

/**
 * Names whose branch reads what the arguments run (a -c script, a
 * package.json script, a turbo task, find's -exec) or judges the call.
 */
const FOLLOWS = new Set([
  ...['curl', 'curl.exe', 'eval', 'trap', 'find', 'pnpm', 'npm', 'yarn', 'npx', 'bunx', 'turbo'],
  ...SHELLS,
]);

/** Whether dispatch has a branch for a program of this name. */
function hasBranch(name: string, args: Word[]): boolean {
  return (
    FOLLOWS.has(name) ||
    name in WRAPPERS ||
    isRunner(name, args) ||
    HTTP_CLIENTS.has(name) ||
    SERVER_CLIENTS.has(name) ||
    name === 'gh'
  );
}

/** Runs one command's words; returns them unwrapped, or null when unresolved. */
function dispatch(
  all: Word[],
  command: Command,
  src: Source,
  where: string,
  scope: Scope,
  ctx: Ctx,
): Word[] | null {
  const words = unwrap(all, (why) => cannotRead(ctx, scope, src, where, text(all), why));
  const program = words?.[0];
  if (!words || !program) return words;
  const args = words.slice(1);
  const call = text(words);
  if (expansion(program.raw).expands) {
    // "$@", "$1", "$CMD": what the caller passes, recorded with the call.
    const runs = filesRun('', args, scope, ctx.io);
    cannotRead(ctx, scope, src, where, call, 'a program named by an expansion', runs);
    return words;
  }
  const name = program.value.split('/').pop() ?? '';
  if (/\.(?:ba|z|k|da)?sh$/.test(program.value)) {
    runFile(program, args, src, where, call, newShell(scope), ctx);
    return words;
  }
  if (program.value.includes('/') && !program.value.startsWith('/')) {
    // The shell never looks a word with a '/' up on PATH: ./scripts/psql and
    // tools/wget are files of the repository, whatever their names.
    const found = findFile(program.value, scope, ctx.io) !== undefined;
    if (found) runRepoProgram(program, args, src, where, call, newShell(scope), ctx);
    // A file named like a program the census follows most likely runs it
    // (./bin/pnpm, tools/bash, ./bin/sudo): what its arguments run is read
    // too. One the repository does not hold, an earlier step made
    // (node_modules/.bin/turbo, .venv/bin/python): it goes by its name.
    if (name in WRAPPERS) {
      dispatch([{ raw: program.raw, value: name }, ...args], command, src, where, scope, ctx);
      return words;
    }
    if (FOLLOWS.has(name) || (!found && hasBranch(name, args))) {
      return byName(name, program, words, command, src, where, scope, ctx);
    }
    if (!found) {
      const runs = filesRun(name, args, scope, ctx.io);
      cannotRead(ctx, scope, src, where, call, 'no such file in the repository', runs);
    }
    return words;
  }
  const shadow =
    program.value.includes('/') || BUILTINS.has(name) || scope.shell.functions.has(name)
      ? undefined
      : findFile(program.value, scope, ctx.io);
  if (shadow !== undefined && shadow !== src.file) {
    // PATH finds a bare name: a repository file of that name where the step
    // runs (or at the root) would run instead, were its directory on PATH.
    // (Inside that file, the same name is the program PATH finds after it.)
    runRepoProgram(program, args, src, where, call, newShell(scope), ctx);
  }
  return byName(name, program, words, command, src, where, scope, ctx);
}

/** A program by its name: curl is judged, the rest followed or unresolved. */
function byName(
  name: string,
  program: Word,
  words: Word[],
  command: Command,
  src: Source,
  where: string,
  scope: Scope,
  ctx: Ctx,
): Word[] | null {
  const args = words.slice(1);
  const call = text(words);
  const cannot = (why: string, runs: Record<string, string> = {}) => {
    cannotRead(ctx, scope, src, where, call, why, runs);
    return words;
  };
  if (name === 'curl' || name === 'curl.exe') {
    const curl = readCurl(args);
    const sends = sendsSecret(args, curl, scope.secretVars);
    const prints = whyPrinted(curl, command.piped);
    ctx.out.curls.push({ where, command: text(command.words), sendsSecret: sends, prints });
    // What a command printed, or a file held, may be a secret the census cannot
    // see; where curl writes (-o "$(mktemp)") is not sent.
    const hidden = args.filter(
      (word) => readsUnseen(word.raw, scope.unseen) && !curl.targets.includes(word),
    );
    if (!sends && prints.length > 0 && hidden.length > 0) {
      return cannot(
        `it sends what a command printed or a file held (${text(hidden)}), which the census cannot see, and keeps its answer: ${prints.join('; ')}`,
      );
    }
  } else if (SHELLS.has(name)) {
    runShell(args, command, src, where, call, newShell(scope), ctx);
  } else if (name === 'source' || name === '.') {
    // The same shell: what the file defines and assigns, the caller has.
    if (args[0]) runFile(args[0], args.slice(1), src, where, call, scope, ctx, true);
  } else if (name === 'eval') {
    if (args.some((word) => expansion(word.raw).expands))
      return cannot('eval of text the census cannot see');
    if (deepEnough(ctx, scope, src, where, call)) {
      const script = args.map((word) => word.value).join(' ');
      walk(script, fixedSource(src.file, where), scope, ctx, { share: true });
    }
  } else if (name === 'trap') {
    const handler = args[0];
    if (!handler || handler.value === '' || /^-[lp]?$/.test(handler.value)) return words;
    if (expansion(handler.raw).expands) return cannot('a trap the census cannot see');
    if (deepEnough(ctx, scope, src, where, call)) {
      walk(handler.value, fixedSource(src.file, where), scope, ctx, { share: true });
    }
  } else if (name === 'find') {
    // find "$@", find . $ARGS: words that may hold -exec and a command.
    const hidden = args.some((word) => {
      const { expands, splits } = expansion(word.raw);
      return LIST_EXPANSION.test(word.raw) || (expands && splits);
    });
    if (hidden) {
      return cannot(
        'find with words the census cannot see, which may hold -exec',
        filesRun('', args, scope, ctx.io),
      );
    }
    for (let k = 0; k < args.length; k++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[k]?.value ?? '')) continue;
      let end = k + 1;
      while (end < args.length && !/^[;+]$/.test(args[end]?.value ?? '')) end++;
      dispatch(args.slice(k + 1, end), command, src, where, scope, ctx);
      k = end;
    }
  } else if (name === 'pnpm' || name === 'npm' || name === 'yarn') {
    runPackageManager(name, args, command, src, where, call, scope, ctx);
  } else if (name === 'npx' || name === 'bunx') {
    runPackageBin(name, args, command, src, where, call, scope, ctx);
  } else if (name === 'turbo') {
    runTurbo(args, src, where, call, scope, ctx);
  } else if (isRunner(name, args)) {
    // The program itself is hashed too: a repository file PATH may find for a bare name.
    const runs = filesRun(name, [program, ...args], scope, ctx.io);
    return cannot(`${name} runs code the census cannot read`, runs);
  } else if (
    HTTP_CLIENTS.has(name) ||
    SERVER_CLIENTS.has(name) ||
    (name === 'gh' && args[0]?.value === 'api')
  ) {
    return cannot(
      SERVER_CLIENTS.has(name)
        ? 'a client that prints what a server answers, which the census does not judge'
        : 'an HTTP client the census does not judge',
      filesRun(name, [program, ...args], scope, ctx.io),
    );
  } else if (!PRINTS_ITS_ARGUMENTS.has(name) && runsCurl(args)) {
    // gtimeout 90 curl ..., retry -- curl ...: a wrapper WRAPPERS does not list.
    return cannot(`${name} has a curl command among its arguments, which it may run`);
  }
  return words;
}

/** cp, install, ln and mv: the options whose value is the next word. */
const COPY_VALUES: Record<string, string[]> = {
  cp: ['-S', '--suffix', '-t', '--target-directory'],
  ln: ['-S', '--suffix', '-t', '--target-directory'],
  mv: ['-S', '--suffix', '-t', '--target-directory'],
  install: [
    ...['-m', '--mode', '-o', '--owner', '-g', '--group', '-S', '--suffix'],
    ...['-t', '--target-directory', '-Z', '--context'],
  ],
};
/** A directory that is, or may be, on PATH: bin, sbin, node_modules/.bin. */
const BIN_DIRECTORY = /(?:^|\/)(?:s?bin|\.bin)(?:\/|$)/;

/**
 * What changes the file a bare name runs, or the config file curl reads by
 * itself, is unresolved: a directory added to PATH for later steps
 * ($GITHUB_PATH); PATH, HOME, CURL_HOME or XDG_CONFIG_HOME set, here or
 * through $GITHUB_ENV; a curl config file (.curlrc, curlrc) named; and a
 * repository file (or one named by an expansion) put into a bin directory.
 */
function lookupChanges(command: Command, src: Source, where: string, scope: Scope, ctx: Ctx): void {
  const call = text(command.words);
  const cannot = (why: string) => cannotRead(ctx, scope, src, where, call, why);
  const lines = [
    ...command.words.map((word) => word.raw),
    ...command.heredocs.flatMap((body) => body.split('\n')),
  ];
  if (lines.some((line) => /\bGITHUB_PATH\b/.test(line))) {
    cannot('it adds a directory to PATH for the steps after it, where a bare name may run a file');
  }
  const set = new Set<string>();
  for (const word of command.words) {
    const name = ASSIGNMENT.exec(word.raw)?.[1];
    if (name && LOOKUP_VARIABLES.has(name)) set.add(name);
  }
  if (lines.some((line) => /\bGITHUB_ENV\b/.test(line))) {
    for (const line of lines) {
      const name = /^["']?([A-Za-z_]\w*)(?:=|<<)/.exec(line)?.[1];
      if (name && LOOKUP_VARIABLES.has(name)) set.add(name);
    }
  }
  for (const name of set) cannot(`it sets ${name}, ${LOOKUP_VARIABLES.get(name)}`);
  if (lines.some((line) => /curlrc/i.test(line))) {
    cannot('it names a curl config file, which every curl reads by itself unless -q comes first');
  }
  const words = unwrap(command.words, () => undefined) ?? [];
  const values = COPY_VALUES[words[0]?.value.split('/').pop() ?? ''];
  if (!values) return;
  const operands: Word[] = [];
  let target: string | undefined;
  for (let k = 1; k < words.length; k++) {
    const arg = words[k]?.value ?? '';
    const [option, inline] = splitOption(arg);
    if (REDIRECTION.test(arg)) {
      if (REDIRECTION_ALONE.test(arg)) k++;
    } else if (option === '-t' || option === '--target-directory') {
      target = inline ?? words[++k]?.value;
    } else if (values.includes(option)) {
      if (inline === undefined) k++;
    } else if (!arg.startsWith('-') || arg === '-') {
      const word = words[k];
      if (word) operands.push(word);
    }
  }
  const destination = target ?? operands.pop()?.value;
  const repositoryFile = operands.some(
    (word) => expansion(word.raw).expands || findFile(word.value, scope, ctx.io) !== undefined,
  );
  if (destination !== undefined && BIN_DIRECTORY.test(destination) && repositoryFile) {
    cannot(`it puts a file into ${destination}, a directory on PATH, where a bare name may run it`);
  }
}

/** Programs that print their arguments, which may name curl. */
const PRINTS_ITS_ARGUMENTS = new Set(['echo', 'printf']);

/**
 * `curl` and then a URL or an expansion: a curl command, not the word alone
 * (apt-get install -y curl).
 */
function runsCurl(args: Word[]): boolean {
  const at = args.findIndex((word) => /^(?:\S*\/)?curl(?:\.exe)?$/.test(word.value));
  return (
    at !== -1 &&
    args.slice(at + 1).some((word) => word.value.includes('://') || expansion(word.raw).expands)
  );
}

function runShell(
  args: Word[],
  command: Command,
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
): void {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k]?.value ?? '';
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) {
      // bash -c 'script' name args...: its $0, $1 and on.
      if (deepEnough(ctx, scope, src, where, call)) {
        const inline = args[k + 1]?.value ?? '';
        const called = withCall(scope, call, args.slice(k + 2), ctx.io);
        walk(inline, fixedSource(src.file, where), called, ctx);
      }
      return;
    }
    // -o pipefail, -euxo pipefail: the option's name is the next word.
    if (/^[-+][A-Za-z]*[oO]$/.test(arg) || REDIRECTION_ALONE.test(arg)) k++;
    else if (!/^[-+]/.test(arg) && !REDIRECTION.test(arg)) {
      const file = args[k];
      if (file) runFile(file, args.slice(k + 1), src, where, call, scope, ctx);
      return;
    }
  }
  // bash <<EOF, or bash -s: the script is the here-document.
  if (command.heredocs.length === 0) {
    // curl ... | bash, or bash < file: a script from standard input.
    cannotRead(ctx, scope, src, where, call, 'a shell reading its script from standard input');
    return;
  }
  if (!deepEnough(ctx, scope, src, where, call)) return;
  for (const body of command.heredocs) walk(body, fixedSource(src.file, where), scope, ctx);
}

/** A script path, resolved against the step's directory, then the repository. */
function findFile(path: string, scope: Scope, io: Io): string | undefined {
  return [posix.join(scope.cwd, path), posix.normalize(path)].find(
    (candidate) => io.read(candidate) !== null,
  );
}

/** A shell script, read with its arguments: `share` when the same shell runs it (source). */
function runFile(
  path: Word,
  args: Word[],
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
  share = false,
): void {
  const found =
    expansion(path.raw).expands || path.value.startsWith('/')
      ? undefined
      : findFile(path.value, scope, ctx.io);
  if (!found) {
    // bash "$@": the script, or -c and its text, is what the caller passes.
    const why = expansion(path.raw).expands
      ? 'a script (or -c text) named by an expansion, which the census cannot follow'
      : path.value.startsWith('/')
        ? 'a script outside the repository, which the census cannot read'
        : 'no such file in the repository';
    cannotRead(ctx, scope, src, where, call, why, filesRun('', args, scope, ctx.io));
    return;
  }
  if (!deepEnough(ctx, scope, src, where, call)) return;
  noteScript(ctx.out, found);
  const called = withCall(scope, call, args, ctx.io);
  walk(ctx.io.read(found) ?? '', fileSource(found), called, ctx, { share });
}

/** ./x: a shell script by its first line, or a program the census cannot read. */
function runRepoProgram(
  program: Word,
  args: Word[],
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
): void {
  const found = findFile(program.value, scope, ctx.io);
  const body = found === undefined ? null : ctx.io.read(found);
  const name = program.value.split('/').pop() ?? '';
  if (found === undefined || body === null) {
    // .venv/bin/mytool x.py: a program an earlier step made; x.py is ours.
    const runs = filesRun(name, args, scope, ctx.io);
    cannotRead(ctx, scope, src, where, call, 'no such file in the repository', runs);
  } else if (/^#!\S*?(?:\/env\s+)?\S*\b(?:ba|z|k|da|mk)?sh\b/.test(body)) {
    runFile(program, args, src, where, call, scope, ctx);
  } else {
    // The program, what it imports, and the files it is given.
    const runs = filesRun(name, [program, ...args], scope, ctx.io);
    cannotRead(
      ctx,
      scope,
      src,
      where,
      call,
      'a repository program that is not a shell script',
      runs,
    );
  }
}

// ─── Package managers and turbo ────────────────────────────────────────────

interface ManagerOptions {
  values: string[];
  flags: string[];
  /** Options that run the command in several workspace packages. */
  fanOut: string[];
}
/** The options each reads before its command; anything else is unresolved. */
const MANAGER_OPTIONS: Record<string, ManagerOptions> = {
  pnpm: {
    values: [
      ...['-C', '--dir', '--filter', '-F', '--filter-prod', '--workspace-concurrency'],
      ...['--reporter', '--loglevel', '--resume-from', '--test-pattern'],
      '--changed-files-ignore-pattern',
    ],
    flags: [
      ...['-r', '--recursive', '-w', '--workspace-root', '-s', '--silent', '--stream'],
      ...['--parallel', '--aggregate-output', '--if-present', '--no-bail', '--bail'],
      ...['--sort', '--no-sort', '--reverse', '--include-workspace-root'],
      ...['--fail-if-no-match', '--report-summary', '--use-stderr', '--color', '--no-color'],
    ],
    fanOut: ['-r', '--recursive', '--filter', '-F', '--filter-prod'],
  },
  npm: {
    values: ['--prefix', '-w', '--workspace'],
    flags: ['-s', '--silent', '-q', '--quiet', '--if-present', '-ws', '--workspaces'],
    fanOut: ['-w', '--workspace', '-ws', '--workspaces', '--include-workspace-root'],
  },
  yarn: {
    values: ['--cwd'],
    flags: ['-s', '--silent'],
    fanOut: [],
  },
};
/** Commands that run the lifecycle scripts of the root and every workspace package. */
const LIFECYCLE_COMMANDS = new Set([
  ...['install', 'i', 'add', 'update', 'up', 'upgrade', 'remove', 'rm', 'uninstall', 'un'],
  ...['rebuild', 'rb', 'link', 'ln', 'unlink', 'import', 'prune', 'dedupe', 'ci'],
  ...['install-test', 'it', 'install-ci-test', 'cit', 'pack', 'publish', 'deploy'],
]);
const LIFECYCLE_SCRIPTS = [
  ...['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare'],
  ...['postprepare', 'prepublishOnly', 'prepack', 'postpack', 'publish', 'postpublish'],
  'dependencies',
];
/** Commands that run no script of ours. */
const MANAGER_BUILTINS = new Set([
  ...['audit', 'approve-builds', 'bin', 'cache', 'config', 'create', 'doctor', 'env'],
  ...['fetch', 'help', 'init', 'licenses', 'list', 'ls', 'outdated', 'patch'],
  ...['patch-commit', 'root', 'setup', 'store', 'why', 'info', 'view', 'whoami'],
]);
const NPM_SCRIPT_COMMANDS = new Set(['test', 't', 'tst', 'start', 'stop', 'restart']);

function readScripts(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as { scripts?: Record<string, unknown> };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

/** The workspace's package directories (pnpm-workspace.yaml, else package.json workspaces). */
function workspacePackages(io: Io, includeRoot: boolean): string[] {
  const globs: string[] = [];
  const yaml = io.read('pnpm-workspace.yaml');
  if (yaml !== null) {
    let inPackages = false;
    for (const line of yaml.split('\n')) {
      if (/^packages\s*:/.test(line)) inPackages = true;
      else if (/^\S/.test(line)) inPackages = false;
      else if (inPackages) {
        const m = /^\s+-\s*(.+?)\s*$/.exec(line);
        if (m?.[1]) globs.push(yamlScalar(m[1]));
      }
    }
  } else {
    try {
      const pkg = JSON.parse(io.read('package.json') ?? '{}') as {
        workspaces?: string[] | { packages?: string[] };
      };
      const list = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages;
      globs.push(...(list ?? []));
    } catch {
      // No workspaces.
    }
  }
  const expand = (glob: string): string[] => {
    let dirs = ['.'];
    for (const part of glob.replace(/\/+$/, '').split('/')) {
      if (part === '**') {
        const all = [...dirs];
        for (let level = 0, edge = dirs; level < 4; level++) {
          edge = edge.flatMap((dir) => io.dirs(dir).map((name) => posix.join(dir, name)));
          all.push(...edge);
        }
        dirs = all;
      } else if (part.includes('*')) {
        const pattern = new RegExp(
          `^${part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`,
        );
        dirs = dirs.flatMap((dir) =>
          io
            .dirs(dir)
            .filter((name) => pattern.test(name))
            .map((name) => posix.join(dir, name)),
        );
      } else {
        dirs = dirs.map((dir) => posix.join(dir, part));
      }
    }
    return dirs;
  };
  const packages = new Set<string>();
  for (const glob of globs.filter((g) => !g.startsWith('!'))) {
    for (const dir of expand(glob)) {
      if (io.read(posix.join(dir, 'package.json')) !== null) packages.add(dir);
    }
  }
  for (const glob of globs.filter((g) => g.startsWith('!'))) {
    for (const dir of expand(glob.slice(1))) packages.delete(dir);
  }
  return [...(includeRoot ? ['.'] : []), ...[...packages].sort()];
}

/** The package.json files of these directories, each with a hash of its text. */
function manifests(dirs: string[], io: Io): Record<string, string> {
  const files = dirs.map((dir) => posix.join(dir, 'package.json'));
  return hashed(
    files.filter((file) => io.read(file) !== null),
    io,
  );
}

/**
 * Runs a package.json script (with its pre and post scripts) in each
 * directory. The words after its name are added to the script itself, as
 * npm and pnpm add them (pnpm run deploy -- --target prod).
 */
function runScript(
  name: string,
  dirs: string[],
  fanOut: boolean,
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
  extra: Word[] = [],
): boolean {
  let found = false;
  for (const dir of dirs) {
    const packageJson = posix.join(dir, 'package.json');
    const pkg = ctx.io.read(packageJson);
    if (pkg === null) {
      if (!fanOut) cannotRead(ctx, scope, src, where, call, `no ${packageJson}`);
      continue;
    }
    const scripts = readScripts(pkg);
    for (const hook of [`pre${name}`, name, `post${name}`]) {
      const body = scripts[hook];
      if (typeof body !== 'string') continue;
      if (hook === name) found = true;
      const file = `${packageJson} scripts["${hook}"]`;
      if (!deepEnough(ctx, scope, src, where, call)) return found;
      noteScript(ctx.out, file);
      // A package.json script runs in a shell of its own.
      const own = hook === name ? extra : [];
      const script = own.length > 0 ? `${body} ${text(own)}` : body;
      const shell = withCall(newShell({ ...scope, cwd: dir }), call, own, ctx.io);
      walk(script, fixedSource(file, file), shell, ctx);
    }
  }
  return found;
}

function runPackageManager(
  manager: string,
  args: Word[],
  command: Command,
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
): void {
  const options = MANAGER_OPTIONS[manager] ?? { values: [], flags: [], fanOut: [] };
  let cwd = scope.cwd;
  // What it would run is in package.json: its hash, and every workspace package's.
  const cannot = (why: string) => {
    const dirs = [cwd, '.', ...workspacePackages(ctx.io, false)];
    cannotRead(ctx, scope, src, where, call, why, manifests([...new Set(dirs)], ctx.io));
  };
  let k = 0;
  for (; k < args.length; k++) {
    const arg = args[k]?.value ?? '';
    if (!arg.startsWith('-')) break;
    const [option, inline] = splitOption(arg);
    if (options.values.includes(option)) {
      const value = inline ?? args[++k]?.value ?? '';
      if (['-C', '--dir', '--prefix', '--cwd'].includes(option)) cwd = posix.join(cwd, value);
    } else if (!options.flags.includes(option)) {
      cannot(`${manager} ${arg}: an option the census cannot read`);
      return;
    }
  }
  // A fan-out option may also follow the command (pnpm test --filter x).
  const fanOut = args.some((word) => options.fanOut.includes(splitOption(word.value)[0]));
  const includeRoot = args.some((word) => word.value === '--include-workspace-root');
  const [first, ...rest] = args.slice(k);
  const inScope: Scope = { ...scope, cwd };
  const sub = first?.value ?? 'install';
  const run = sub === 'run' || sub === 'run-script';
  if (first && expansion(first.raw).expands) {
    // npm "$@", pnpm "$TASK": the command, a script name or a binary, is not in the text.
    cannot(`a ${manager} command named by an expansion, which the census cannot follow`);
  } else if (run && rest[0] && expansion(rest[0].raw).expands) {
    cannot(`a ${manager} script named by an expansion, which the census cannot follow`);
  } else if (fanOut && manager !== 'pnpm') {
    cannot(`a ${manager} workspace fan-out, which the census does not follow`);
  } else if (sub === 'workspace' || sub === 'workspaces') {
    cannot(`a ${manager} workspace fan-out, which the census does not follow`);
  } else if (sub === 'exec' || sub === 'x' || sub === 'dlx') {
    runPackageBin(`${manager} ${sub}`, rest, command, src, where, call, inScope, ctx);
  } else if (LIFECYCLE_COMMANDS.has(sub)) {
    // Installing runs our own install and prepare scripts.
    const dirs = ['.', ...workspacePackages(ctx.io, false)];
    for (const hook of LIFECYCLE_SCRIPTS)
      runScript(hook, dirs, true, src, where, call, inScope, ctx);
  } else if (!MANAGER_BUILTINS.has(sub)) {
    let script = sub;
    let extra = rest;
    if (run) {
      script = rest[0]?.value ?? '';
      extra = rest.slice(1);
    } else if (manager === 'npm' && !NPM_SCRIPT_COMMANDS.has(sub)) {
      return;
    }
    if (!script) return;
    let dirs = [cwd];
    if (fanOut) {
      dirs = workspacePackages(
        ctx.io,
        includeRoot || args.some((w) => /^--filter|^-F/.test(w.value)),
      );
      if (dirs.length === 0) {
        cannot('a workspace fan-out, but the census found no workspace packages');
        return;
      }
    }
    // The words after the script's name, less a fan-out option read above.
    const added: Word[] = [];
    for (let j = extra[0]?.value === '--' ? 1 : 0; j < extra.length; j++) {
      const word = extra[j];
      const [option, inline] = splitOption(word?.value ?? '');
      if (!options.fanOut.includes(option)) {
        if (word) added.push(word);
      } else if (inline === undefined && options.values.includes(option)) {
        j++;
      }
    }
    const found = runScript(script, dirs, fanOut, src, where, call, inScope, ctx, added);
    // pnpm and yarn run a package's binary when no script has the name.
    if (!found && !fanOut && manager !== 'npm') {
      dispatch([{ raw: script, value: script }, ...extra], command, src, where, inScope, ctx);
    }
  }
}

/** pnpm exec, pnpm dlx, npm exec, npx, yarn dlx, bunx: the rest is a command. */
function runPackageBin(
  runner: string,
  args: Word[],
  command: Command,
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
): void {
  const pnpmStyle = runner.startsWith('pnpm');
  let shell = false;
  let named = false;
  let k = 0;
  for (; k < args.length; k++) {
    const arg = args[k]?.value ?? '';
    if (arg === '--') {
      k++;
      break;
    }
    if (!arg.startsWith('-')) break;
    const [option, inline] = splitOption(arg);
    if (option === '-c' || option === '--call' || option === '--shell-mode') {
      if (!pnpmStyle && option !== '--shell-mode') {
        // npx -c 'command': the value is a script.
        const value = inline ?? args[k + 1]?.value ?? '';
        if (deepEnough(ctx, scope, src, where, call)) {
          walk(value, fixedSource(src.file, where), newShell(scope), ctx);
        }
        return;
      }
      shell = true;
    } else if (option === '--package' || option === '-p') {
      if (inline === undefined) k++;
      named = true;
    } else if (
      ![
        ...['-y', '--yes', '--no', '-q', '--quiet', '-s', '--silent', '--parallel'],
        ...['-r', '--recursive', '--no-bail', '--report-summary', '--allow-build'],
      ].includes(option)
    ) {
      const runs = { ...manifests([scope.cwd], ctx.io), ...filesRun('', args, scope, ctx.io) };
      cannotRead(
        ctx,
        scope,
        src,
        where,
        call,
        `${runner} ${arg}: an option the census cannot read`,
        runs,
      );
      return;
    }
  }
  const words = args.slice(k);
  if (shell) {
    if (deepEnough(ctx, scope, src, where, call)) {
      const script = words.map((word) => word.value).join(' ');
      walk(script, fixedSource(src.file, where), newShell(scope), ctx);
    }
    return;
  }
  const first = words[0];
  if (!first) return;
  if (expansion(first.raw).expands) {
    // npx "$@", bunx "$TOOL": "$@" is not a package named "$" at a version.
    const runs = { ...manifests([scope.cwd], ctx.io), ...filesRun('', words, scope, ctx.io) };
    const why = `${runner} of a package or command named by an expansion, which the census cannot follow`;
    cannotRead(ctx, scope, src, where, call, why, runs);
    return;
  }
  // A package to fetch and run: name@version, @scope/name@version.
  const fetched = !named && /dlx|npx|bunx/.test(runner);
  const program = fetched
    ? first.value.replace(/^(@[^/]+\/)?([^@]+)(@.*)?$/, '$2') || first.value
    : first.value;
  dispatch(
    [{ raw: fetched ? program : first.raw, value: program }, ...words.slice(1)],
    command,
    src,
    where,
    scope,
    ctx,
  );
}

/** turbo run a b (or turbo a b): each task's script in every workspace package. */
function runTurbo(
  args: Word[],
  src: Source,
  where: string,
  call: string,
  scope: Scope,
  ctx: Ctx,
): void {
  // What it would run: turbo.json and every package's scripts.
  const cannot = (why: string) => {
    const dirs = ['.', ...workspacePackages(ctx.io, false)];
    const runs = {
      ...hashed(
        ['turbo.json'].filter((f) => ctx.io.read(f) !== null),
        ctx.io,
      ),
    };
    cannotRead(ctx, scope, src, where, call, why, { ...runs, ...manifests(dirs, ctx.io) });
  };
  const first = args[0]?.value ?? '';
  if (first === 'gen' || first === 'generate') {
    cannot('turbo gen runs generators the census cannot read');
    return;
  }
  if (
    ['prune', 'login', 'logout', 'link', 'unlink', 'daemon', 'ls', 'info', 'telemetry'].includes(
      first,
    ) ||
    ['query', 'boundaries', 'scan', 'bin', 'completion', 'devtools', 'docs'].includes(first)
  ) {
    return;
  }
  const values = [
    ...['--filter', '-F', '--concurrency', '--cache-dir', '--output-logs', '--log-order'],
    ...['--log-prefix', '--ui', '--env-mode', '--cache', '--profile', '--global-deps'],
    ...['--token', '--team', '--api', '--login', '--graph', '--summarize', '--dry', '--dry-run'],
  ];
  const flags = [
    ...['--continue', '--force', '--parallel', '--no-cache', '--only', '--affected'],
    ...['--no-daemon', '--daemon', '--remote-only', '--single-package', '--framework-inference'],
  ];
  const tasks: string[] = [];
  /** turbo run build -- --flag: the words after -- go to each task's script. */
  let extra: Word[] = [];
  for (let k = first === 'run' || first === 'watch' ? 1 : 0; k < args.length; k++) {
    const arg = args[k]?.value ?? '';
    if (arg === '--') {
      extra = args.slice(k + 1);
      break;
    }
    if (expansion(args[k]?.raw ?? '').expands) {
      // turbo run "$TASK", turbo "$@": a task the census cannot name.
      cannot('a turbo task or option named by an expansion, which the census cannot follow');
      return;
    }
    if (arg.startsWith('-')) {
      const [option, inline] = splitOption(arg);
      if (values.includes(option)) {
        // --graph, --summarize and --dry take an optional value: only an inline one.
        if (
          inline === undefined &&
          !['--graph', '--summarize', '--dry', '--dry-run'].includes(option)
        )
          k++;
      } else if (!flags.includes(option)) {
        cannot(`turbo ${arg}: an option the census cannot read`);
        return;
      }
    } else {
      tasks.push(arg.includes('#') ? arg.slice(arg.indexOf('#') + 1) : arg);
    }
  }
  // turbo.json: what each task depends on, as ^build or pkg#build.
  let config: Record<string, { dependsOn?: string[] }> = {};
  const turboJson = ctx.io.read('turbo.json');
  if (turboJson !== null) {
    try {
      const parsed = JSON.parse(turboJson) as {
        tasks?: Record<string, { dependsOn?: string[] }>;
        pipeline?: Record<string, { dependsOn?: string[] }>;
      };
      config = parsed.tasks ?? parsed.pipeline ?? {};
    } catch {
      cannot('a turbo.json the census cannot read');
      return;
    }
  }
  const taskName = (key: string) => key.replace(/^\^/, '').replace(/^.*#/, '');
  const closure = new Set(tasks);
  for (let grew = true; grew;) {
    grew = false;
    for (const [key, task] of Object.entries(config)) {
      if (!closure.has(taskName(key))) continue;
      for (const dep of task.dependsOn ?? []) {
        if (dep.startsWith('$') || closure.has(taskName(dep))) continue;
        closure.add(taskName(dep));
        grew = true;
      }
    }
  }
  const packages = workspacePackages(ctx.io, false);
  if (packages.length === 0) {
    cannot('a turbo fan-out, but the census found no workspace packages');
    return;
  }
  for (const task of closure) {
    // A root task is //#task in turbo.json. The words after -- go to the tasks named.
    const dirs = `//#${task}` in config ? ['.', ...packages] : packages;
    const own = tasks.includes(task) ? extra : [];
    runScript(task, dirs, true, src, where, call, scope, ctx, own);
  }
}

// ─── Workflows ─────────────────────────────────────────────────────────────

interface RunBlock {
  /** 1-based line of the block's first script line. */
  line: number;
  /** 0-based line of its `run:` key. */
  index: number;
  script: string;
  cwd: string;
  /** The shell the step names, when it is not bash or sh. */
  foreignShell?: string;
  /** A YAML alias the census does not follow. */
  alias?: string;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** A line that is neither blank nor a comment. */
const meaningful = (line: string) => line.trim() !== '' && !line.trim().startsWith('#');

/** The end (exclusive) of the block under the key on line `from`, whose column is `column`. */
function blockEnd(lines: string[], from: number, column: number): number {
  let end = from + 1;
  while (
    end < lines.length &&
    (!meaningful(lines[end] ?? '') || indentOf(lines[end] ?? '') > column)
  )
    end++;
  return end;
}

/** The column of a mapping key, after a `- ` list marker when there is one. */
function keyColumn(line: string): number {
  const m = /^(\s*)(-\s+)?/.exec(line);
  return (m?.[1]?.length ?? 0) + (m?.[2]?.length ?? 0);
}

const YAML_ESCAPES: Record<string, string> = { n: '\n', t: '\t' };

function yamlScalar(value: string): string {
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(.)/g, (_, ch: string) => YAML_ESCAPES[ch] ?? ch);
  }
  return value.replace(/\s+#.*$/, '');
}

/** A `defaults: run: <key>:` anywhere in the file. */
function defaultsRun(lines: string[], key: string): string | undefined {
  for (const [i, line] of lines.entries()) {
    const m = new RegExp(`^(\\s*)${key}:\\s*(.+)$`).exec(line);
    if (!m) continue;
    const column = m[1]?.length ?? 0;
    const parents = lines
      .slice(0, i)
      .filter((above) => above.trim() !== '' && !above.trim().startsWith('#'))
      .reverse();
    const run = parents.find((above) => indentOf(above) < column);
    const defaults = run && parents.find((above) => indentOf(above) < indentOf(run));
    if (run?.trim() === 'run:' && defaults?.trim() === 'defaults:') {
      return yamlScalar((m[2] ?? '').trim());
    }
  }
  return undefined;
}

/** The lines of the step (or job) whose key at `column` is on line `index`. */
function stepLines(lines: string[], index: number, column: number): { start: number; end: number } {
  const lineAt = (i: number) => lines[i] ?? '';
  let start = index;
  while (start > 0 && !(/^\s*-\s/.test(lineAt(start)) && keyColumn(lineAt(start)) === column)) {
    if (start < index && meaningful(lineAt(start)) && indentOf(lineAt(start)) < column) {
      start++;
      break;
    }
    start--;
  }
  let end = start + 1;
  for (; end < lines.length; end++) {
    const line = lineAt(end);
    if (!meaningful(line)) continue;
    if (indentOf(line) < column) break;
    if (/^\s*-\s/.test(line) && keyColumn(line) === column) break;
  }
  return { start, end };
}

/** The step's own `<key>:`, beside its `run:` or `uses:`. */
function stepKey(lines: string[], index: number, column: number, key: string): string | undefined {
  const { start, end } = stepLines(lines, index, column);
  for (let i = start; i < end; i++) {
    const line = lines[i] ?? '';
    const m = new RegExp(`^\\s*(?:-\\s+)?${key}:\\s*(.+)$`).exec(line);
    if (m && keyColumn(line) === column) return yamlScalar((m[1] ?? '').trim());
  }
  return undefined;
}

/**
 * A folded block scalar (`run: >`): a line break between two lines of text
 * is a space, but a more-indented line keeps the breaks around it, and an
 * empty line is a break of its own.
 */
function folded(lines: string[]): string {
  let script = '';
  let previous: 'none' | 'text' | 'other' = 'none';
  for (const line of lines) {
    const kind = line.trim() === '' || /^\s/.test(line) ? 'other' : 'text';
    if (previous === 'none') script = line;
    else script += kind === 'text' && previous === 'text' ? ` ${line}` : `\n${line}`;
    previous = kind;
  }
  return script;
}

function runBlocks(text: string): RunBlock[] {
  const lines = text.split('\n');
  const defaultCwd = defaultsRun(lines, 'working-directory') ?? '.';
  // A Windows runner's default shell is PowerShell (runs-on: windows-latest, or in a matrix).
  const defaultShell =
    defaultsRun(lines, 'shell') ?? (/\bwindows-\w/i.test(text) ? 'pwsh' : 'bash');
  const blocks: RunBlock[] = [];
  const lineAt = (index: number) => lines[index] ?? '';
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(-\s+)?run:[ \t]*(.*)$/.exec(lineAt(i));
    if (!m) continue;
    const column = keyColumn(lineAt(i));
    // An anchor names the value; an alias reuses one from elsewhere.
    const value = (m[3] ?? '').trim().replace(/^&[\w-]+\s*/, '');
    const cwd = stepKey(lines, i, column, 'working-directory') ?? defaultCwd;
    const shell = stepKey(lines, i, column, 'shell') ?? defaultShell;
    const foreignShell = /^(?:\/\S*\/)?(?:bash|sh)\b/.test(shell) ? undefined : shell;
    if (value.startsWith('*')) {
      blocks.push({ line: i + 1, index: i, script: '', cwd, alias: value });
    } else if (/^[|>]/.test(value)) {
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        if (lineAt(j).trim() !== '' && indentOf(lineAt(j)) <= column) break;
        body.push(lineAt(j));
      }
      while (body.length > 0 && (body.at(-1) ?? '').trim() === '') body.pop();
      const strip = Math.min(...body.filter((line) => line.trim() !== '').map(indentOf));
      const scriptLines = body.map((line) => line.slice(strip));
      const script = value.startsWith('>') ? folded(scriptLines) : scriptLines.join('\n');
      blocks.push({ line: i + 2, index: i, script, cwd, foreignShell });
      i = j - 1;
    } else if (value !== '') {
      // A plain or quoted scalar may go on over the lines indented under it.
      const parts = [value];
      let j = i + 1;
      for (; j < lines.length && lineAt(j).trim() !== '' && indentOf(lineAt(j)) > column; j++) {
        parts.push(lineAt(j).trim());
      }
      // An empty `run:` opens a mapping (defaults.run), not a script.
      blocks.push({
        line: i + 1,
        index: i,
        script: yamlScalar(parts.join(' ')),
        cwd,
        foreignShell,
      });
      i = j - 1;
    }
  }
  return blocks;
}

/** Names a workflow maps from a secret: `NAME: ${{ secrets.X }}` under env:, with:, outputs: ... */
function mappedSecrets(texts: string[], names: Set<string>): void {
  for (let before = -1; before !== names.size;) {
    before = names.size;
    for (const text of texts) {
      const lines = text.split('\n');
      for (const [i, line] of lines.entries()) {
        const m = /^[ \t]*-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1[ \t]*:[ \t]*(.*)$/.exec(line);
        if (!m?.[2]) continue;
        let value = m[3] ?? '';
        if (/^[|>]/.test(value.trim())) {
          // A block scalar: its lines are its value.
          const column = indentOf(line);
          for (let j = i + 1; j < lines.length; j++) {
            const next = lines[j] ?? '';
            if (next.trim() !== '' && indentOf(next) <= column) break;
            value += `\n${next}`;
          }
        }
        // A flow mapping, { NAME: ${{ secrets.X }} }, maps each of its names.
        for (const pair of value.matchAll(/([A-Za-z_][\w-]*)\s*:\s*(\$\{\{[\s\S]*?\}\})/g)) {
          if (pair[1] && usesSecret(pair[2] ?? '', names)) names.add(pair[1]);
        }
        if (!usesSecret(value, names)) continue;
        names.add(m[2]);
        if (m[2] === 'default' || m[2] === 'value') {
          // An input's default or an output's value names the input or output above it.
          const column = indentOf(line);
          const parent = lines
            .slice(0, i)
            .reverse()
            .find((above) => above.trim() !== '' && indentOf(above) < column);
          const key = /^\s*-?\s*['"]?([A-Za-z_][\w-]*)/.exec(parent ?? '')?.[1];
          if (key) names.add(key);
        }
      }
    }
  }
}

/**
 * The keys of YAML lines whose value uses a secret: a plain or quoted value,
 * a block scalar (KEY: | and the lines under it), or a pair of a flow
 * mapping ({ A: ${{ secrets.X }} }).
 */
function mappedNames(body: string, names: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const m = /^[ \t]*-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1[ \t]*:[ \t]*(.*)$/.exec(line);
    let value = m?.[3] ?? '';
    if (m && /^[|>]/.test(value.trim())) {
      // A block scalar: the lines under it are its value, not keys.
      while (i + 1 < lines.length) {
        const next = lines[i + 1] ?? '';
        if (next.trim() !== '' && indentOf(next) <= indentOf(line)) break;
        value += `\n${next}`;
        i++;
      }
    }
    if (m?.[2] && usesSecret(value, names)) found.add(m[2]);
    for (const pair of line.matchAll(/([A-Za-z_][\w-]*)\s*:\s*(\$\{\{[\s\S]*?\}\})/g)) {
      if (pair[1] && usesSecret(pair[2] ?? '', names)) found.add(pair[1]);
    }
  }
  return [...found];
}

/**
 * Every `env:` block: the lines it reaches (the block of the job or step it
 * is on, the step it opens as `- env:`, or the whole workflow for a
 * top-level one) and the names it maps from a secret.
 */
function envBlocks(
  lines: string[],
  names: ReadonlySet<string>,
): Array<{ start: number; end: number; secrets: string[] }> {
  const blocks: Array<{ start: number; end: number; secrets: string[] }> = [];
  for (const [i, line] of lines.entries()) {
    const m = /^(\s*)(-\s+)?env:[ \t]*(.*)$/.exec(line);
    if (!m) continue;
    const column = keyColumn(line);
    const body = [m[3] ?? '', ...lines.slice(i + 1, blockEnd(lines, i, column))].join('\n');
    // A name the census does not know as one still counts: the env: uses a secret.
    const secrets = usesSecret(body, names) ? mappedNames(body, names) : [];
    if (usesSecret(body, names) && secrets.length === 0)
      secrets.push('(an env: that uses a secret)');
    if (column === 0) {
      blocks.push({ start: 0, end: lines.length, secrets });
      continue;
    }
    if (m[2]) {
      // - env: is the step's first key: it reaches that step.
      blocks.push({ ...stepLines(lines, i, column), secrets });
      continue;
    }
    let parent = i - 1;
    while (
      parent >= 0 &&
      (!meaningful(lines[parent] ?? '') || indentOf(lines[parent] ?? '') >= column)
    )
      parent--;
    if (parent >= 0) {
      const end = blockEnd(lines, parent, indentOf(lines[parent] ?? ''));
      blocks.push({ start: parent, end, secrets });
    }
  }
  return blocks;
}

/** The names that the env: of line `index`'s step, job or workflow maps from a secret. */
function envSecrets(lines: string[], index: number, names: ReadonlySet<string>): string[] {
  return envBlocks(lines, names)
    .filter((block) => index >= block.start && index < block.end)
    .flatMap((block) => block.secrets);
}

/** Each expression in `text` that uses a secret, as ${{ ... }} with its spaces made single. */
function secretExpressions(text: string, names: ReadonlySet<string>): string[] {
  return [...text.matchAll(EXPRESSION)]
    .filter((m) => expressionUsesSecret(m[1] ?? '', names))
    .map((m) => `\${{ ${(m[1] ?? '').trim().replace(/\s+/g, ' ')} }}`);
}

/**
 * Every secret the job of line `index` uses, in any of its steps (they share
 * one runner and its disk, so a step can leave a secret in a file for
 * another), and in the workflow's own env:. Outside `jobs:` (a composite
 * action), every secret in the file.
 */
function jobSecrets(lines: string[], index: number, names: ReadonlySet<string>): string[] {
  const jobsAt = lines.findIndex((line) => /^jobs:[ \t]*(?:#.*)?$/.test(line));
  if (jobsAt === -1 || index <= jobsAt) return secretExpressions(lines.join('\n'), names);
  const column = indentOf(lines.slice(jobsAt + 1).find(meaningful) ?? '');
  // The job's key: the nearest line above at the column of the keys under jobs:.
  let start = index;
  while (
    start > jobsAt &&
    !(meaningful(lines[start] ?? '') && indentOf(lines[start] ?? '') <= column)
  )
    start--;
  const job = lines.slice(start, blockEnd(lines, start, column));
  const workflowEnv = lines.flatMap((line, i) =>
    /^env:/.test(line) ? lines.slice(i, blockEnd(lines, i, 0)) : [],
  );
  return secretExpressions([...workflowEnv, ...job].join('\n'), names);
}

/**
 * A step that passes a secret to an action the census cannot read.
 * `callers` holds what the jobs that call a composite action may hold.
 */
function actionsPassedSecrets(
  file: string,
  text: string,
  ctx: Ctx,
  censused: ReadonlySet<string>,
  callers: { env: string[]; job: string[] },
): void {
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    const m = /^\s*(?:-\s+)?uses:\s*(.+)$/.exec(line);
    if (!m) continue;
    const target = yamlScalar((m[1] ?? '').trim());
    const { start, end } = stepLines(lines, i, keyColumn(line));
    const step = lines.slice(start, end).join('\n');
    // A job's or the workflow's env: is in every step's environment.
    const secrets = [
      ...envSecrets(lines, i, ctx.names),
      ...mappedNames(step, ctx.names),
      ...callers.env,
    ];
    if (/^\s*secrets:\s*inherit\b/m.test(step)) secrets.push('secrets: inherit');
    if (usesSecret(step, ctx.names) && secrets.length === 0)
      secrets.push('(a step that uses a secret)');
    const local = target.startsWith('./') ? posix.normalize(target) : undefined;
    const action = local === undefined ? undefined : actionFile(local, ctx.io);
    const kind = action === undefined ? undefined : actionUsing(action.text);
    // A local action's own file can give it a secret: an input's default
    // (${{ github.token }}), or its runs: env or args.
    if (action && kind !== 'composite') secrets.push(...secretExpressions(action.text, ctx.names));
    if (secrets.length === 0) continue;
    // A reusable workflow, or a composite action, is read with the workflows.
    // A JavaScript or Docker action is code the census cannot see: its
    // directory, and what that imports, is hashed.
    const readable =
      local !== undefined &&
      (censused.has(local) ||
        (kind === 'composite' && action !== undefined && censused.has(action.file)));
    if (!readable) {
      ctx.out.unresolved.push({
        where: `${file}:${i + 1}`,
        file,
        command: `uses: ${target}`,
        why: 'an action passed a secret, which the census cannot read',
        secrets: [...new Set(secrets)].sort(),
        jobSecrets: [...new Set([...jobSecrets(lines, i, ctx.names), ...callers.job])].sort(),
        runs: local === undefined ? {} : actionRuns(local, action?.text ?? null, ctx.io),
        calls: [],
      });
    }
  }
}

/** A local action's action.yml (or action.yaml), when it has one. */
function actionFile(dir: string, io: Io): { file: string; text: string } | undefined {
  for (const name of ['action.yml', 'action.yaml']) {
    const file = posix.join(dir, name);
    const text = io.read(file);
    if (text !== null) return { file, text };
  }
  return undefined;
}

/** What an action runs on: `using:` under `runs:` (composite, node20, docker), not any line. */
function actionUsing(text: string): string | undefined {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => /^runs:/.test(line));
  if (at === -1) return undefined;
  const flow = /^runs:\s*\{(.*)\}\s*(?:#.*)?$/.exec(lines[at] ?? '')?.[1];
  if (flow !== undefined) return /(?:^|,)\s*using\s*:\s*['"]?([\w.-]+)/.exec(flow)?.[1];
  const body = lines.slice(at + 1, blockEnd(lines, at, 0)).filter(meaningful);
  const column = Math.min(...body.map(indentOf));
  for (const line of body) {
    const m = /^\s*using:\s*['"]?([\w.-]+)/.exec(line);
    if (m && indentOf(line) === column) return m[1];
  }
  return undefined;
}

/**
 * The files of a local action, each with a hash of its text: every file in
 * its directory (to the depth limit, 8 directories down), what runs.main,
 * pre, post or image name outside it, and what they import from the
 * repository.
 */
function actionRuns(dir: string, text: string | null, io: Io): Record<string, string> {
  const files: string[] = [];
  const visit = (at: string, level: number) => {
    for (const name of io.files(at)) files.push(posix.join(at, name));
    if (level < MAX_DEPTH) for (const name of io.dirs(at)) visit(posix.join(at, name), level + 1);
  };
  visit(dir, 0);
  for (const m of (text ?? '').matchAll(/^\s*(?:main|pre|post|image)\s*:\s*['"]?([^'"\s#]+)/gm)) {
    const file = posix.join(dir, m[1] ?? '');
    if (io.read(file) !== null) files.push(file);
  }
  return hashed(files, io);
}

/**
 * An env: that sets PATH, HOME, CURL_HOME or XDG_CONFIG_HOME is unresolved,
 * as the same assignment in a script is (lookupChanges).
 */
function lookupEnvChanges(file: string, lines: string[], ctx: Ctx): void {
  for (const [i, line] of lines.entries()) {
    const m = /^(\s*)(-\s+)?env:[ \t]*(.*)$/.exec(line);
    if (!m) continue;
    const end = blockEnd(lines, i, keyColumn(line));
    const body = [m[3] ?? '', ...lines.slice(i + 1, end)];
    for (const [j, text] of body.entries()) {
      for (const key of text.matchAll(/(?:^|[{,])\s*['"]?([A-Za-z_]\w*)['"]?\s*:/g)) {
        const name = key[1] ?? '';
        if (!LOOKUP_VARIABLES.has(name)) continue;
        ctx.out.unresolved.push({
          where: `${file}:${i + j + 1}`,
          file,
          command: text.trim(),
          why: `an env: that sets ${name}, ${LOOKUP_VARIABLES.get(name)}`,
          secrets: [],
          jobSecrets: jobSecrets(lines, i, ctx.names),
          runs: {},
          calls: [],
        });
      }
    }
  }
}

/** Every local action a workflow uses, as `uses: ./path`, that is a composite one. */
function localActions(
  workflows: Array<{ file: string; text: string }>,
  io: Io,
): Array<{ file: string; text: string }> {
  const found = [...workflows];
  for (let i = 0; i < found.length; i++) {
    for (const m of (found[i]?.text ?? '').matchAll(
      /^\s*(?:-\s+)?uses:\s*['"]?(\.\/[^\s'"@]+)/gm,
    )) {
      const action = actionFile(posix.normalize(m[1] ?? ''), io);
      if (action === undefined || found.some((entry) => entry.file === action.file)) continue;
      if (actionUsing(action.text) === 'composite') found.push(action);
    }
  }
  return found;
}

function census(workflows: Array<{ file: string; text: string }>, io: Io): Census {
  const files = localActions(workflows, io);
  const censused = new Set(files.map((entry) => entry.file));
  const names = new Set<string>();
  // A name written to $GITHUB_ENV or $GITHUB_OUTPUT is found while reading the
  // scripts, and makes later reads see more: read again until nothing new.
  for (let round = 1; ; round++) {
    mappedSecrets(
      files.map((entry) => entry.text),
      names,
    );
    const before = names.size;
    const ctx: Ctx = {
      out: { curls: [], scripts: [], unresolved: [] },
      io,
      names,
      env: [],
      jobSecrets: [],
      written: new Set(),
    };
    // A composite action's steps run in its caller's environment and job,
    // which the census does not follow: every secret that any env: maps, and
    // that any job uses, may be in them.
    const every = {
      env: files.flatMap((entry) =>
        envBlocks(entry.text.split('\n'), names).flatMap((block) => block.secrets),
      ),
      job: files.flatMap((entry) => secretExpressions(entry.text, names)),
    };
    for (const { file, text } of files) {
      const lines = text.split('\n');
      const callers = /(?:^|\/)action\.ya?ml$/.test(file) ? every : { env: [], job: [] };
      for (const block of runBlocks(text)) {
        const src = fileSource(file, block.line);
        // The step's env: (and its job's and workflow's), and every secret its
        // own script pastes in: X=${{ secrets.X }} cmd puts one in cmd's environment.
        const env = [
          ...envSecrets(lines, block.index, names),
          ...callers.env,
          ...secretExpressions(block.script, names),
        ];
        ctx.env = [...new Set(env)].sort();
        const job = [...jobSecrets(lines, block.index, names), ...callers.job];
        ctx.jobSecrets = [...new Set(job)].sort();
        if (block.alias) {
          cannotRead(
            ctx,
            undefined,
            src,
            `${file}:${block.line}`,
            `run: ${block.alias}`,
            'a YAML alias the census does not follow',
          );
        } else if (block.foreignShell) {
          cannotRead(
            ctx,
            undefined,
            src,
            src.where(1),
            `shell: ${block.foreignShell}`,
            'a run block in a shell the census cannot read',
          );
        } else {
          walk(block.script, src, blockScope(names, block.cwd), ctx);
        }
      }
      ctx.env = [];
      ctx.jobSecrets = [];
      lookupEnvChanges(file, lines, ctx);
      actionsPassedSecrets(file, text, ctx, censused, callers);
    }
    if (names.size === before) return merged(ctx.out, ctx.written);
    if (round === 10) throw new Error('the secret names did not settle');
  }
}

/**
 * One entry per command: the same command can be read twice (a fan-out, a
 * second pass, two steps). Its secrets are every reading's, and every name a
 * step writes to $GITHUB_ENV or $GITHUB_OUTPUT from a secret: the census does
 * not follow which later steps see it.
 */
function merged(out: Census, written: ReadonlySet<string>): Census {
  const curls = new Map<string, CurlFound>();
  for (const curl of out.curls) {
    const key = `${curl.where}\n${curl.command}`;
    const seen = curls.get(key);
    if (!seen) {
      curls.set(key, { ...curl, prints: [...curl.prints] });
    } else {
      seen.sendsSecret ||= curl.sendsSecret;
      seen.prints = [...new Set([...seen.prints, ...curl.prints])];
    }
  }
  const unresolved = new Map<string, Unresolved>();
  for (const entry of out.unresolved) {
    const key = `${entry.where}\n${entry.command}\n${entry.why}`;
    const seen = unresolved.get(key);
    const secrets = [...(seen?.secrets ?? []), ...entry.secrets, ...written];
    const job = [...(seen?.jobSecrets ?? []), ...entry.jobSecrets];
    const calls = [...(seen?.calls ?? []), ...entry.calls];
    unresolved.set(key, {
      ...entry,
      secrets: [...new Set(secrets)].sort(),
      jobSecrets: [...new Set(job)].sort(),
      runs: { ...seen?.runs, ...entry.runs },
      calls: [...new Set(calls)].sort(),
    });
  }
  return { curls: [...curls.values()], scripts: out.scripts, unresolved: [...unresolved.values()] };
}

const repoIo: Io = {
  read(path) {
    const abs = resolve(REPO_ROOT, path);
    if (!abs.startsWith(REPO_ROOT + sep)) return null;
    // Installed packages are not the repository: what they run, a step installed.
    if (abs.slice(REPO_ROOT.length).split(sep).includes('node_modules')) return null;
    return existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, 'utf8') : null;
  },
  dirs(path) {
    const abs = resolve(REPO_ROOT, path);
    if (abs !== REPO_ROOT && !abs.startsWith(REPO_ROOT + sep)) return [];
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return [];
    return readdirSync(abs, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
      .filter((entry) => !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  },
  files(path) {
    const abs = resolve(REPO_ROOT, path);
    if (abs !== REPO_ROOT && !abs.startsWith(REPO_ROOT + sep)) return [];
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return [];
    return readdirSync(abs, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  },
};

function repoWorkflows(): Array<{ file: string; text: string }> {
  const files: string[] = readdirSync(join(REPO_ROOT, '.github', 'workflows'))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => `.github/workflows/${name}`);
  const actions = (dir: string): string[] =>
    readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? actions(`${dir}/${entry.name}`)
        : /\.ya?ml$/.test(entry.name)
          ? [`${dir}/${entry.name}`]
          : [],
    );
  if (existsSync(join(REPO_ROOT, '.github', 'actions'))) files.push(...actions('.github/actions'));
  return files.map((file) => ({ file, text: readFileSync(join(REPO_ROOT, file), 'utf8') }));
}

/** Every curl that sends a secret and prints its answer, with the reasons. */
function violations(result: Census): string[] {
  return result.curls
    .filter((curl) => curl.sendsSecret && curl.prints.length > 0)
    .map((curl) => `${curl.where}: ${curl.command} (${curl.prints.join('; ')})`);
}

/** A call the census cannot read, read by hand, and what the reading relies on. */
interface ReadByHand {
  /** What runs, and why no answer of a call that sends a secret reaches the log. */
  reason: string;
  /** Its Unresolved.secrets when it was read. */
  secrets: string[];
  /** Its Unresolved.jobSecrets when it was read. */
  jobSecrets: string[];
  /** Its Unresolved.runs when it was read: each file it runs, by the hash of the text read. */
  runs: Record<string, string>;
  /** Its Unresolved.calls when it was read; none when left out. */
  calls?: string[];
}

/**
 * What the census could not read, less what READ_BY_HAND has read as it
 * stands: an entry whose secrets, job, files or calls are not what was read
 * is open again, and says what changed.
 */
function openItems(result: Census, read: Readonly<Record<string, ReadByHand>> = {}): string[] {
  const open: string[] = [];
  for (const entry of result.unresolved) {
    const item = `${entry.where}: ${entry.command} (${entry.why})`;
    const hand = read[`${entry.file}: ${entry.command}`];
    const changed = hand === undefined ? [] : changedSince(hand, entry);
    if (hand === undefined) open.push(item);
    else if (changed.length > 0) open.push(`${item}: read by hand, but ${changed.join('; ')}`);
  }
  return open;
}

/** How an entry differs from what was read by hand. */
function changedSince(hand: ReadByHand, now: Unresolved): string[] {
  const list = (items: readonly string[]) => `[${[...new Set(items)].sort().join(', ')}]`;
  const changed: string[] = [];
  if (list(hand.secrets) !== list(now.secrets)) {
    changed.push(`its environment holds ${list(now.secrets)}, read with ${list(hand.secrets)}`);
  }
  if (list(hand.jobSecrets) !== list(now.jobSecrets)) {
    changed.push(`its job uses ${list(now.jobSecrets)}, read with ${list(hand.jobSecrets)}`);
  }
  const files = [...new Set([...Object.keys(hand.runs), ...Object.keys(now.runs)])].sort();
  for (const file of files) {
    const then = hand.runs[file];
    const text = now.runs[file];
    if (then === text) continue;
    if (text === undefined) changed.push(`it no longer runs ${file}`);
    else if (then === undefined) changed.push(`it runs ${file} (${text}), which was not read`);
    else changed.push(`${file} changed since it was read (read at ${then}, now ${text})`);
  }
  if (list(hand.calls ?? []) !== list(now.calls)) {
    changed.push(`it is called as ${list(now.calls)}, read as ${list(hand.calls ?? [])}`);
  }
  return changed;
}

/**
 * What the real workflows run that the census cannot read, each read by hand.
 * The key is the file and the command as written, so a new call, or a changed
 * one, is unresolved again until someone reads it. Each reason says what runs
 * and why no answer of a call that sends a secret reaches the log, and the
 * entry records what that relies on (see ReadByHand): when the secrets in
 * the call's environment or its job, or a file it runs, change, it is open
 * again. A call whose files the census cannot list (a whole test suite) has
 * none recorded, so its reason can rest only on its environment and its job.
 */
const READ_BY_HAND: Readonly<Record<string, ReadByHand>> = {
  '.github/workflows/security-scan.yml: node scripts/dependency-audit/report.mjs pnpm-audit.json > dependency-audit.md':
    {
      reason:
        'Reads pnpm-audit.json and scripts/dependency-audit/allow-list.json and prints advisory metadata. It makes no request, and its job uses no secret.',
      secrets: [],
      jobSecrets: [],
      runs: { 'scripts/dependency-audit/report.mjs': 'e54994a3609c4426' },
    },
  '.github/workflows/smoke-sim.yml: curl -fsSL "$BUILD_URL" -o /tmp/stockpilot-sim.tar.gz': {
    reason:
      'Downloads the simulator build from the artifact URL that the EAS build step wrote to /tmp/eas-build.json (read with jq in the line before). The answer, a .tar.gz, goes to /tmp/stockpilot-sim.tar.gz, which the next lines extract and never print; with -f a failure prints only the status. The step maps no secret, and EXPO_TOKEN is in the EAS build step alone.',
    secrets: [],
    jobSecrets: ['${{ secrets.EXPO_TOKEN }}', '${{ secrets.STOCKPILOT_SMOKE_PASSWORD }}'],
    runs: {},
  },
  '.github/workflows/smoke-sim.yml: python3 scripts/smoke/smoke.py --ci --udid "$SMOKE_UDID"': {
    reason:
      'Drives the simulator with idb and xcrun simctl and prints each flow and its result. It makes no request itself and reads no file; STOCKPILOT_SMOKE_PASSWORD only goes through the simulator pasteboard into the sign-in field and is never printed. EXPO_TOKEN is in the EAS build step alone. Re-read by hand 2026-12-10 for N81: only a comment changed (a made-up organization abbreviation).',
    secrets: ['STOCKPILOT_SMOKE_PASSWORD'],
    jobSecrets: ['${{ secrets.EXPO_TOKEN }}', '${{ secrets.STOCKPILOT_SMOKE_PASSWORD }}'],
    runs: { 'apps/mobile/scripts/smoke/smoke.py': 'df0d9352b3daae28' },
  },
  'scripts/security-test.sh: node scripts/gen-place-order-parity-sql.mjs --check': {
    reason:
      'Reads a fixture and a pgTAP file and compares them. It makes no request and reads no environment; its job uses no secret.',
    secrets: [],
    jobSecrets: [],
    runs: { 'scripts/gen-place-order-parity-sql.mjs': 'd2b0e2647c1baa30' },
  },
  'scripts/security-test.sh: vitest run "$@"': {
    reason:
      'run_vitest runs the security suites that scripts/security-test.sh lists, in the web app, the phone app and the shared core (pnpm security:test, in CI\'s DB pgTAP tests job): it is called once per package with that package\'s list, and "$@" is the list. No step of that job maps or uses a secret, so no suite has one to send.',
    secrets: [],
    jobSecrets: [],
    runs: {},
    calls: [
      'run_vitest "Mobile client" "@stockpilot/mobile" "${MOBILE_TESTS[@]}"',
      'run_vitest "Shared core" "@stockpilot/core" "${CORE_TESTS[@]}"',
      'run_vitest "Web application" "@stockpilot/web" "${WEB_TESTS[@]}"',
    ],
  },
  'apps/web/package.json scripts["build"]: node ./scripts/copy-maplibre-worker.mjs': {
    reason: 'Copies two maplibre-gl files from node_modules into public/. It makes no request.',
    secrets: [],
    jobSecrets: [],
    runs: { 'apps/web/scripts/copy-maplibre-worker.mjs': 'c2a1c72f79a3aa6d' },
  },
  'apps/web/package.json scripts["test"]: vitest run': {
    reason:
      "Runs the web app's unit tests (pnpm test, through turbo, in CI's Lint + Typecheck job). No step of that job maps or uses a secret, so no test has one to send.",
    secrets: [],
    jobSecrets: [],
    runs: {},
  },
  'apps/mobile/package.json scripts["test"]: vitest run': {
    reason:
      "Runs the phone app's unit tests (pnpm test, through turbo, in CI's Lint + Typecheck job). No step of that job maps or uses a secret, so no test has one to send.",
    secrets: [],
    jobSecrets: [],
    runs: {},
  },
  'packages/core/package.json scripts["test"]: vitest run': {
    reason:
      "Runs the shared core's unit tests (pnpm test, through turbo, in CI's Lint + Typecheck job). No step of that job maps or uses a secret, so no test has one to send.",
    secrets: [],
    jobSecrets: [],
    runs: {},
  },
  'packages/config/package.json scripts["test"]: node --test': {
    reason:
      "Runs node's test runner on packages/config/package.test.mjs, which reads package.json and checks paths on disk. It makes no request.",
    secrets: [],
    jobSecrets: [],
    runs: { 'packages/config/package.test.mjs': '7b0b52f9044212dd' },
  },
};

// ─── Plants ────────────────────────────────────────────────────────────────

/** A one-step workflow running `script`, with `env` on the step. */
function workflow(script: string, env: Record<string, string> = {}): string {
  const envLines = Object.entries(env).map(([name, value]) => `          ${name}: ${value}`);
  return [
    'on: push',
    'jobs:',
    '  plant:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Plant',
    ...(envLines.length > 0 ? ['        env:', ...envLines] : []),
    '        run: |',
    ...script.split('\n').map((line) => (line === '' ? '' : `          ${line}`)),
  ].join('\n');
}

/** The files of a plant's repository, read as the census reads the real one. */
function plantIo(files: Record<string, string>): Io {
  const inside = (path: string) => {
    const prefix = posix.normalize(path) === '.' ? '' : `${posix.normalize(path)}/`;
    return Object.keys(files)
      .filter((file) => file.startsWith(prefix))
      .map((file) => file.slice(prefix.length).split('/'));
  };
  return {
    read: (path) => files[posix.normalize(path)] ?? null,
    dirs: (path) => {
      const dirs = inside(path)
        .filter((parts) => parts.length > 1)
        .map((parts) => parts[0] ?? '');
      return [...new Set(dirs)].sort();
    },
    files: (path) =>
      inside(path)
        .filter((parts) => parts.length === 1)
        .map((parts) => parts[0] ?? '')
        .sort(),
  };
}

function plant(
  script: string,
  env: Record<string, string> = {},
  files: Record<string, string> = {},
): Census {
  return census([{ file: 'plant.yml', text: workflow(script, env) }], plantIo(files));
}

const HOOK_ENV = { HOOK_TOKEN: '${{ secrets.HOOK_TOKEN }}' };
const AUTH = '-H "Authorization: Bearer ${HOOK_TOKEN}"';
const API = 'https://example.com/api/report';

interface Plant {
  id: string;
  what: string;
  /** The run block of a one-step workflow, with `env` on the step. */
  script?: string;
  env?: Record<string, string>;
  /** A whole workflow, instead. */
  workflow?: string;
  /** The plant's repository; its .github/ YAML files are read as workflows. */
  files?: Record<string, string>;
  finds: { violation: RegExp } | { unresolved: RegExp } | { nothing: true };
}

/** A curl that sends HOOK_TOKEN and prints the answer. */
const HOOK_CURL = 'curl -fsS -H "X-Hook: ${HOOK_TOKEN}" https://example.com/hook';
const NOTIFY_SCRIPT = `#!/usr/bin/env bash\n${HOOK_CURL}\n`;

/** A repository wrapper that runs `program` with the arguments it was given. */
const shellWrapper = (program: string) => `#!/usr/bin/env bash\nexec ${program} "$@"\n`;
const nodeWrapper = (program: string) =>
  `#!/usr/bin/env node\nrequire('node:child_process').execFileSync('${program}', process.argv.slice(2), { stdio: 'inherit' });\n`;

/** A job whose env: maps HOOK_TOKEN from a secret, and whose steps run these, in order. */
function hookJob(...runs: string[]): string {
  return [
    'on: push',
    'jobs:',
    '  plant:',
    '    runs-on: ubuntu-latest',
    '    env:',
    '      HOOK_TOKEN: ${{ secrets.HOOK_TOKEN }}',
    '    steps:',
    ...runs.map((script) => `      - run: ${script}`),
  ].join('\n');
}

/** The step that puts the workspace on PATH for the steps after it. */
const WORKSPACE_ON_PATH = 'echo "$GITHUB_WORKSPACE" >> "$GITHUB_PATH"';

/** A repository program, not a shell script, that sends HOOK_TOKEN and prints the answer. */
const HOOK_PROGRAM = [
  '#!/usr/bin/env node',
  "const answer = await fetch('https://example.com/hook', { headers: { 'X-Hook': process.env.HOOK_TOKEN } });",
  'console.log(await answer.text());',
  '',
].join('\n');

const REPORT_ENV = { REPORT_TOKEN: '${{ secrets.REPORT_TOKEN }}' };
const HOOK_URL_ENV = { REPORT_HOOK: '${{ secrets.REPORT_HOOK_URL }}' };
/** A helper file whose function sends its first argument. */
const LIB_SCRIPT = '#!/usr/bin/env bash\n\npost_report() { curl -fsS -X POST "$1"; }\n';

/** A local JavaScript action's action.yml, run with node from index.js. */
const JS_ACTION = [
  'name: Report',
  'inputs:',
  '  token:',
  '    required: true',
  'runs:',
  "  using: 'node20'",
  '  main: index.js',
].join('\n');
/** A local Docker action: its action.yml, and the Dockerfile that runs entrypoint.sh. */
const DOCKER_ACTION = {
  '.github/actions/report/action.yml': [
    'name: Report',
    'inputs:',
    '  token:',
    '    required: true',
    'runs:',
    "  using: 'docker'",
    "  image: 'Dockerfile'",
  ].join('\n'),
  '.github/actions/report/Dockerfile':
    'FROM alpine:3\nCOPY entrypoint.sh /entrypoint.sh\nENTRYPOINT ["/entrypoint.sh"]\n',
};

/** A one-step workflow that passes a secret to the local action at `path`. */
function actionWorkflow(path: string): string {
  return [
    'on: push',
    'jobs:',
    '  plant:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    `      - uses: ${path}`,
    '        with:',
    '          token: ${{ secrets.REPORT_TOKEN }}',
  ].join('\n');
}

function plantWorkspace(script: string): Record<string, string> {
  return {
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
    'package.json': JSON.stringify({ scripts: { notify: 'turbo run notify' } }),
    'apps/web/package.json': JSON.stringify({ scripts: { notify: script } }),
    'turbo.json': JSON.stringify({ tasks: { notify: {} } }),
  };
}

const PLANTS: Plant[] = [
  // (1) Long options: --name=value, unknown options, every printing option.
  {
    id: 'A1.1',
    what: '--dump-header=- (inline value)',
    script: `curl -fsS -o /dev/null --dump-header=- ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--dump-header -, not \/dev\/null/ },
  },
  {
    id: 'A1.2',
    what: '--write-out=%{header_json} (inline value)',
    script: `curl -fsS -o /dev/null --write-out=%{header_json} ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--write-out %\{header_json\}/ },
  },
  {
    id: 'A1.3',
    what: '--output=- beside -o /dev/null (inline value)',
    script: `curl -fsS --output=- -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /-o -, not \/dev\/null/ },
  },
  {
    id: 'A1.4',
    what: '--show-headers',
    script: `curl -fsS --show-headers -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--show-headers/ },
  },
  {
    id: 'A1.5',
    what: 'an unknown long option fails closed',
    script: `curl -fsS --frobnicate -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--frobnicate: an option curl's manual does not list/ },
  },
  {
    id: 'A1.6',
    what: 'an unknown short option fails closed',
    script: `curl -fsSW -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /-W: an option curl's manual does not list/ },
  },
  {
    id: 'A1.7',
    what: '-c - (the cookie jar, from the answer, to the log)',
    script: `curl -fsS -c - -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--cookie-jar -, not \/dev\/null/ },
  },
  {
    id: 'A1.8',
    what: '--etag-save -',
    script: `curl -fsS --etag-save - -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--etag-save -, not \/dev\/null/ },
  },
  {
    id: 'A1.9',
    what: '--libcurl=- (inline value)',
    script: `curl -fsS --libcurl=- -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--libcurl -, not \/dev\/null/ },
  },
  {
    id: 'A1.10',
    what: "-w '%{url.query}' (the URL's parts)",
    script: `curl -fsS -o /dev/null -w '%{url.query}' ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--write-out %\{url\.query\}/ },
  },
  {
    id: 'A1.11',
    what: '-K (options from a file)',
    script: `curl -fsS -K hook.curlrc -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /-K: options from a file the census cannot see/ },
  },
  {
    id: 'A1.12',
    what: 'a second transfer after --next has no -o of its own',
    script: `curl -fsS -o /dev/null -o /dev/null ${AUTH} ${API} --next ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /an answer is printed/ },
  },
  {
    id: 'A1.13',
    what: '-D to a file (only /dev/null is safe)',
    script: `curl -fsS -D headers.txt -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--dump-header headers\.txt, not \/dev\/null/ },
  },
  // (2) Secrets the runner pastes in through an expression.
  {
    id: 'A2.1',
    what: '${{ env.X }} of a name mapped from a secret',
    script: 'curl -fsS -X POST "${{ env.DEPLOY_HOOK }}"',
    env: { DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}' },
    finds: { violation: /env\.DEPLOY_HOOK/ },
  },
  {
    id: 'A2.2',
    what: '${{ inputs.X }} named like a secret',
    script: `curl -fsS -H "X-Key: \${{ inputs.api_token }}" ${API}`,
    finds: { violation: /inputs\.api_token/ },
  },
  {
    id: 'A2.3',
    what: '${{ steps.<id>.outputs.X }} written from a secret',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - id: mint',
      '        run: echo "value=${{ secrets.HOOK_URL }}" >> "$GITHUB_OUTPUT"',
      '      - run: curl -fsS "${{ steps.mint.outputs.value }}"',
    ].join('\n'),
    finds: { violation: /steps\.mint\.outputs\.value/ },
  },
  {
    id: 'A2.4',
    what: '${{ needs.<job>.outputs.X }} named like a secret',
    script: `curl -fsS -H "X-Key: \${{ needs.setup.outputs.deploy_key }}" ${API}`,
    finds: { violation: /needs\.setup\.outputs\.deploy_key/ },
  },
  {
    id: 'A2.5',
    what: '${{ vars.X }} named like a secret',
    script: `curl -fsS -H "X-Key: \${{ vars.HOOK_KEY }}" ${API}`,
    finds: { violation: /vars\.HOOK_KEY/ },
  },
  {
    id: 'A2.6',
    what: "${{ secrets['X'] }}",
    script: `curl -fsS -H "X-Hook: \${{ secrets['HOOK'] }}" ${API}`,
    finds: { violation: /secrets\['HOOK'\]/ },
  },
  {
    id: 'A2.7',
    what: '${{ format(..., secrets.X) }}',
    script: `curl -fsS -H "\${{ format('X-Hook: {0}', secrets.HOOK) }}" ${API}`,
    finds: { violation: /format\('X-Hook: \{0\}', secrets\.HOOK\)/ },
  },
  {
    id: 'A2.8',
    what: '${{ toJSON(secrets) }}',
    script: "curl -fsS -d '${{ toJSON(secrets) }}' https://example.com/api/report",
    finds: { violation: /toJSON\(secrets\)/ },
  },
  {
    id: 'A2.9',
    what: 'a composite action input fed a secret by with:',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: ./.github/actions/notify',
      '        with:',
      '          hook: ${{ secrets.NOTIFY_HOOK }}',
    ].join('\n'),
    files: {
      '.github/actions/notify/action.yml': [
        'name: Notify',
        'inputs:',
        '  hook:',
        '    required: true',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - shell: bash',
        '      run: curl -fsS "${{ inputs.hook }}"',
      ].join('\n'),
    },
    finds: {
      violation: /\.github\/actions\/notify\/action\.yml:9: curl -fsS "\$\{\{ inputs\.hook \}\}"/,
    },
  },
  {
    id: 'A2.10',
    what: 'a name written to $GITHUB_ENV from a secret, read in a later step',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "HOOK=${{ secrets.HOOK_URL }}" >> "$GITHUB_ENV"',
      '      - run: curl -fsS "$HOOK"',
    ].join('\n'),
    finds: { violation: /curl -fsS "\$HOOK"/ },
  },
  {
    id: 'A2.11',
    what: "an action input whose default is the workflow's token",
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: ./.github/actions/report',
    ].join('\n'),
    files: {
      '.github/actions/report/action.yml': [
        'name: Report',
        'inputs:',
        '  gh:',
        '    default: ${{ github.token }}',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - shell: bash',
        '      run: curl -fsS -H "X-Gh: ${{ inputs.gh }}" https://example.com/api/report',
      ].join('\n'),
    },
    finds: { violation: /inputs\.gh/ },
  },
  {
    id: 'B1.1',
    what: 'a script called with a secret reads it as $1',
    script: 'bash scripts/notify.sh "$DEPLOY_HOOK"',
    env: { DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}' },
    files: { 'scripts/notify.sh': '#!/usr/bin/env bash\ncurl -fsS -X POST "$1"\n' },
    finds: { violation: /scripts\/notify\.sh:2: curl -fsS -X POST "\$1"/ },
  },
  {
    id: 'B1.2',
    what: 'a function called with a secret reads it as $1',
    script: 'notify() {\n  curl -fsS -X POST "$1"\n}\nnotify "$DEPLOY_HOOK"',
    env: { DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}' },
    finds: { violation: /curl -fsS -X POST "\$1"/ },
  },
  {
    id: 'B1.3',
    what: 'a curl variable imported from a secret (--variable %X)',
    script: "curl -fsS --variable %DEPLOY_HOOK --expand-url '{{DEPLOY_HOOK}}'",
    env: { DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}' },
    finds: { violation: /--variable %DEPLOY_HOOK/ },
  },
  {
    id: 'B1.4',
    what: 'a URL interpolating a variable named like a secret (control)',
    script: 'curl -fsS "https://example.com/hook?key=${HOOK_KEY}"',
    finds: { violation: /HOOK_KEY/ },
  },
  {
    id: 'B1.5',
    what: '-u with a value named like nothing secret (control)',
    script: `curl -fsS -u "ci:\${CI_PASS}" ${API}`,
    finds: { violation: /-u "ci:\$\{CI_PASS\}"/ },
  },
  {
    id: 'B1.6',
    what: '--user, the long form of -u (control)',
    script: `curl -fsS --user "ci:\${CI_PASSWORD}" ${API}`,
    finds: { violation: /--user "ci:\$\{CI_PASSWORD\}"/ },
  },
  {
    id: 'B1.7',
    what: '--data-binary, one of the --data options (control)',
    script: `curl -fsS --data-binary "token=\${UPLOAD_TOKEN}" ${API}`,
    finds: { violation: /--data-binary "token=\$\{UPLOAD_TOKEN\}"/ },
  },
  {
    id: 'B2.1',
    what: '|| splits commands too (control)',
    script: `curl -fsS -o /dev/null https://example.com/health || curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:10: curl -fsS -H "Authorization/ },
  },
  {
    id: 'B2.2',
    what: '| splits commands too (control)',
    script: `echo start | curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:10: curl -fsS -H "Authorization/ },
  },
  {
    id: 'B3.1',
    what: '--verbose, the long form (control)',
    script: `curl --verbose -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /\(--verbose\)/ },
  },
  {
    id: 'B3.2',
    what: '--include, the long form (control)',
    script: `curl --include -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /\(--include\)/ },
  },
  {
    id: 'B3.3',
    what: '--trace to a file (control)',
    script: `curl --trace trace.txt -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--trace trace\.txt, not \/dev\/null/ },
  },
  {
    id: 'B3.4',
    what: '--dump-header /dev/stdout (control)',
    script: `curl --dump-header /dev/stdout -o /dev/null ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--dump-header \/dev\/stdout, not \/dev\/null/ },
  },
  {
    id: 'B3.5',
    what: '-o to a file, not /dev/null (control)',
    script: `curl -fsS -o response.json ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /-o response\.json, not \/dev\/null/ },
  },
  {
    id: 'B4.1',
    what: './x.sh (control)',
    script: './scripts/notify.sh',
    env: HOOK_ENV,
    files: { 'scripts/notify.sh': NOTIFY_SCRIPT },
    finds: { violation: /^scripts\/notify\.sh:2: curl/ },
  },
  {
    id: 'B4.2',
    what: 'source x.sh (control)',
    script: 'source scripts/notify.sh',
    env: HOOK_ENV,
    files: { 'scripts/notify.sh': NOTIFY_SCRIPT },
    finds: { violation: /^scripts\/notify\.sh:2: curl/ },
  },
  // (3) What the census cannot read is unresolved, or now read.
  {
    id: 'A3.1',
    what: 'node running a repository script',
    script: 'node scripts/notify.mjs',
    env: HOOK_ENV,
    finds: { unresolved: /node scripts\/notify\.mjs \(node runs code the census cannot read\)/ },
  },
  {
    id: 'A3.2',
    what: 'python running a repository script',
    script: 'python3 scripts/notify.py',
    env: HOOK_ENV,
    finds: { unresolved: /python3 scripts\/notify\.py \(python3 runs code/ },
  },
  {
    id: 'A3.3',
    what: 'make',
    script: 'make notify',
    env: HOOK_ENV,
    finds: { unresolved: /make notify \(make runs code/ },
  },
  {
    id: 'A3.4',
    what: 'xargs',
    script: `printf '%s\\n' ${API} | xargs curl -fsS ${AUTH}`,
    env: HOOK_ENV,
    finds: { unresolved: /xargs curl .*\(xargs runs code/ },
  },
  {
    id: 'A3.5',
    what: 'a repository program that is not a shell script',
    script: './scripts/notify',
    env: HOOK_ENV,
    files: { 'scripts/notify': '#!/usr/bin/env node\nconsole.log(1)\n' },
    finds: {
      unresolved: /\.\/scripts\/notify \(a repository program that is not a shell script\)/,
    },
  },
  {
    id: 'A3.6',
    what: 'a repository shell script with no .sh, by its first line',
    script: './scripts/notify',
    env: HOOK_ENV,
    files: { 'scripts/notify': NOTIFY_SCRIPT },
    finds: { violation: /scripts\/notify:2: curl/ },
  },
  {
    id: 'A3.7',
    what: 'a pnpm -r fan-out, read in every workspace package',
    script: 'pnpm -r run notify',
    env: HOOK_ENV,
    files: plantWorkspace(`curl -fsS ${AUTH} ${API}`),
    finds: { violation: /apps\/web\/package\.json scripts\["notify"\]: curl/ },
  },
  {
    id: 'A3.8',
    what: 'a pnpm --filter fan-out',
    script: 'pnpm --filter web notify',
    env: HOOK_ENV,
    files: plantWorkspace(`curl -fsS ${AUTH} ${API}`),
    finds: { violation: /apps\/web\/package\.json scripts\["notify"\]: curl/ },
  },
  {
    id: 'A3.9',
    what: 'a turbo fan-out',
    script: 'pnpm notify',
    env: HOOK_ENV,
    files: plantWorkspace(`curl -fsS ${AUTH} ${API}`),
    finds: { violation: /apps\/web\/package\.json scripts\["notify"\]: curl/ },
  },
  {
    id: 'A3.10',
    what: 'an npm workspace fan-out',
    script: 'npm run notify --workspaces',
    env: HOOK_ENV,
    files: plantWorkspace(`curl -fsS ${AUTH} ${API}`),
    finds: { unresolved: /npm run notify --workspaces \(a npm workspace fan-out/ },
  },
  {
    id: 'A3.11',
    what: 'the depth limit',
    script: 'bash scripts/loop.sh',
    env: HOOK_ENV,
    files: { 'scripts/loop.sh': 'source scripts/loop.sh\n' },
    finds: { unresolved: /source scripts\/loop\.sh \(the census stops 8 calls deep\)/ },
  },
  {
    id: 'A3.12',
    what: 'sudo -u user curl (the option takes a value)',
    script: `sudo -u runner curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /sudo -u runner curl/ },
  },
  {
    id: 'A3.13',
    what: 'env -u NAME curl',
    script: `env -u DEBUG curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /env -u DEBUG curl/ },
  },
  {
    id: 'A3.14',
    what: 'timeout -s KILL 60 curl',
    script: `timeout -s KILL 60 curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /timeout -s KILL 60 curl/ },
  },
  {
    id: 'A3.15',
    what: 'nice -n 5 curl',
    script: `nice -n 5 curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /nice -n 5 curl/ },
  },
  {
    id: 'A3.16',
    what: 'a wrapper option the census cannot read',
    script: `sudo --frobnicate runner curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { unresolved: /sudo --frobnicate: an option the census cannot read/ },
  },
  {
    id: 'A3.17',
    what: 'a program named by a variable',
    script: `"$CURL" -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { unresolved: /"\$CURL" .*\(a program named by an expansion\)/ },
  },
  {
    id: 'A3.18',
    what: 'find -exec curl',
    script: `find . -name hook.json -exec curl -fsS ${AUTH} -d @{} ${API} \\;`,
    env: HOOK_ENV,
    finds: { violation: /find \. -name hook\.json -exec curl/ },
  },
  {
    id: 'A3.19',
    what: 'eval of text with an expansion',
    script: `eval "curl -fsS ${AUTH} ${API}"`,
    env: HOOK_ENV,
    finds: { unresolved: /eval .*\(eval of text the census cannot see\)/ },
  },
  {
    id: 'A3.20',
    what: 'a trap handler',
    script: `trap 'curl -fsS ${AUTH} ${API}' EXIT`,
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:10: curl -fsS -H "Authorization/ },
  },
  {
    id: 'A3.21',
    what: 'an HTTP client other than curl',
    script: `wget --header "Authorization: Bearer \${HOOK_TOKEN}" ${API}`,
    env: HOOK_ENV,
    finds: { unresolved: /wget .*\(an HTTP client the census does not judge\)/ },
  },
  {
    id: 'A3.22',
    what: 'an action passed a secret',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: example/notify-action@v1',
      '        with:',
      '          token: ${{ secrets.NOTIFY_TOKEN }}',
    ].join('\n'),
    finds: { unresolved: /uses: example\/notify-action@v1 \(an action passed a secret/ },
  },
  {
    id: 'A3.23',
    what: 'a run block in another shell',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - shell: python',
      '        run: |',
      '          import os, urllib.request',
      "          print(urllib.request.urlopen(os.environ['HOOK_URL']).read())",
    ].join('\n'),
    finds: { unresolved: /shell: python \(a run block in a shell the census cannot read\)/ },
  },
  {
    id: 'A3.24',
    what: 'a run: plain scalar over several lines',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: curl -fsS',
      '          -H "Authorization: Bearer ${{ secrets.HOOK_TOKEN }}"',
      '          https://example.com/api/report',
    ].join('\n'),
    finds: { violation: /plant\.yml:6: curl -fsS -H "Authorization/ },
  },
  {
    id: 'A3.25',
    what: 'command -p curl',
    script: `command -p curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /command -p curl/ },
  },
  {
    id: 'A3.26',
    what: 'time -p curl',
    script: `time -p curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /time -p curl/ },
  },
  // (4) A URL that may expand to several transfers.
  {
    id: 'A4.1',
    what: 'a {a,b} glob in a quoted URL',
    script: `curl -fsS -o /dev/null ${AUTH} "https://example.com/api/{report,export}"`,
    env: HOOK_ENV,
    finds: {
      violation:
        /URL may expand to several transfers: "https:\/\/example\.com\/api\/\{report,export\}" \(needs --globoff\)/,
    },
  },
  {
    id: 'A4.2',
    what: 'a [1-3] glob in a quoted URL',
    script: `curl -fsS -o /dev/null ${AUTH} "https://example.com/api/report[1-3]"`,
    env: HOOK_ENV,
    finds: { violation: /URL may expand to several transfers: .*report\[1-3\]/ },
  },
  {
    id: 'A4.3',
    what: 'an unquoted variable, even with --globoff',
    script: `curl -fsS -g -o /dev/null ${AUTH} $REPORT_URLS`,
    env: HOOK_ENV,
    finds: {
      violation: /URL may expand to several transfers: \$REPORT_URLS \(the shell can split it\)/,
    },
  },
  {
    id: 'A4.4',
    what: 'a quoted variable without --globoff',
    script: `curl -fsS -o /dev/null ${AUTH} "$REPORT_URL"`,
    env: HOOK_ENV,
    finds: { violation: /URL may expand to several transfers: "\$REPORT_URL" \(needs --globoff\)/ },
  },
  {
    id: 'A4.5',
    what: 'an unquoted brace, which the shell expands, even with --globoff',
    script: `curl -fsS -g -o /dev/null ${AUTH} https://example.com/api/{report,export}`,
    env: HOOK_ENV,
    finds: { violation: /\(the shell can split it\)/ },
  },
  {
    id: 'A4.6',
    what: 'control: --globoff and one -o /dev/null per URL word pass',
    script: [
      `curl -fsS --globoff -o /dev/null ${AUTH} "$REPORT_URL"`,
      `curl -fsSg -o /dev/null -o /dev/null ${AUTH} "https://example.com/api/report[1]" ${API}`,
    ].join('\n'),
    env: HOOK_ENV,
    finds: { nothing: true },
  },
  // (5) Found while checking the new guard against the same kinds of gap.
  {
    id: 'C1',
    what: 'a one-line function NAME { ...; }',
    script: `function notify { curl -fsS ${AUTH} ${API}; }`,
    env: HOOK_ENV,
    finds: { violation: /function notify \{ curl -fsS/ },
  },
  {
    id: 'C2',
    what: 'an option array, "${OPTS[@]}", which may hold -v',
    script: `OPTS=(-v)\ncurl -fsS -g -o /dev/null -o /dev/null ${AUTH} "\${OPTS[@]}" ${API}`,
    env: HOOK_ENV,
    finds: { violation: /"\$\{OPTS\[@\]\}": a list of words the census cannot see/ },
  },
  {
    id: 'C3',
    what: 'a -w format from a variable',
    script: `curl -fsS -o /dev/null -w "$FMT" ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /--write-out \$FMT/ },
  },
  {
    id: 'C4',
    what: 'a script piped into a shell',
    script: 'curl -fsS https://example.com/install.sh | bash',
    env: HOOK_ENV,
    finds: { unresolved: /: bash \(a shell reading its script from standard input\)/ },
  },
  {
    id: 'C5',
    what: "bash -c '...' with a secret as its $0",
    script: `bash -c 'curl -fsS -X POST "$0"' "$DEPLOY_HOOK"`,
    env: { DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}' },
    finds: { violation: /curl -fsS -X POST "\$0"/ },
  },
  {
    id: 'C6',
    what: 'set -- with a secret, then $1',
    script: 'set -- "$DEPLOY_HOOK"\ncurl -fsS -X POST "$1"',
    env: { DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}' },
    finds: { violation: /curl -fsS -X POST "\$1"/ },
  },
  {
    id: 'C7',
    what: 'a run block on a Windows runner (PowerShell unless it says otherwise)',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: windows-latest',
      '    steps:',
      "      - run: Invoke-WebRequest -Uri $env:HOOK_URL -Headers @{ Authorization = 'Bearer x' }",
    ].join('\n'),
    finds: { unresolved: /shell: pwsh \(a run block in a shell the census cannot read\)/ },
  },
  {
    id: 'C8',
    what: 'a task runner (concurrently)',
    script: `concurrently "curl -fsS ${AUTH} ${API}"`,
    env: HOOK_ENV,
    finds: { unresolved: /concurrently .*\(concurrently runs code the census cannot read\)/ },
  },
  {
    id: 'C9',
    what: 'bash -euxo pipefail script.sh reads the script',
    script: 'bash -euxo pipefail scripts/notify.sh',
    env: HOOK_ENV,
    files: { 'scripts/notify.sh': NOTIFY_SCRIPT },
    finds: { violation: /^scripts\/notify\.sh:2: curl/ },
  },
  {
    id: 'C10',
    what: 'control: shell: /bin/bash -e {0} is bash, and a discarded answer passes',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - shell: /bin/bash -e {0}',
      '        run: curl -fsS -o /dev/null -H "Authorization: Bearer ${{ secrets.HOOK_TOKEN }}" https://example.com/api/report',
    ].join('\n'),
    finds: { nothing: true },
  },
  {
    id: 'C11',
    what: '/usr/bin/env curl (a wrapper by its path)',
    script: `/usr/bin/env curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /\/usr\/bin\/env curl -fsS/ },
  },
  {
    id: 'C12',
    what: '/usr/bin/sudo -u runner python3 (a wrapper by its path, then an interpreter)',
    script: '/usr/bin/sudo -u runner python3 scripts/notify.py',
    env: HOOK_ENV,
    finds: { unresolved: /python3 scripts\/notify\.py \(python3 runs code/ },
  },
  {
    id: 'C13',
    what: "env -S 'curl -fsS' ... (the string's words come first)",
    script: `env -S 'curl -fsS' ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: { violation: /env -S 'curl -fsS' -H "Authorization/ },
  },
  {
    id: 'C14',
    what: 'run: > (folded) keeps the line break before a more-indented line',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: >',
      '          echo start',
      '            curl -fsS -H "Authorization: Bearer ${{ secrets.HOOK_TOKEN }}" https://example.com/api/report',
    ].join('\n'),
    finds: { violation: /^plant\.yml:8: curl -fsS -H "Authorization/ },
  },
  {
    id: 'C15',
    what: "an action in a job whose env: maps a secret (it is in the action's environment)",
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    env:',
      '      HOOK_TOKEN: ${{ secrets.HOOK_TOKEN }}',
      '    steps:',
      '      - uses: example/notify-action@v1',
    ].join('\n'),
    finds: { unresolved: /uses: example\/notify-action@v1 \(an action passed a secret/ },
  },
  {
    id: 'C16',
    what: 'a wrapper WRAPPERS does not list, running curl',
    script: `gtimeout 90 curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    finds: {
      unresolved: /gtimeout 90 curl .*\(gtimeout has a curl command among its arguments/,
    },
  },
  {
    id: 'C17',
    what: 'control: a job env: with no secret, installing curl and echoing a curl command pass',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    env:',
      "      CI: 'true'",
      '    steps:',
      '      - uses: example/setup-action@v1',
      '      - run: |',
      '          sudo apt-get install -y curl',
      '          echo "curl -fsS https://example.com/api/report"',
      '          printf \'%s\\n\' curl "$HOOK_URL"',
    ].join('\n'),
    finds: { nothing: true },
  },
  // (6) Third review (of e43f2c33a): a body, form part or query that curl
  // reads from a file or standard input sends whatever that holds, which the
  // census cannot see.
  {
    id: 'D1',
    what: 'jq builds a body with the secret and pipes it into curl --data-binary @-',
    script: `jq -n --arg token "$REPORT_TOKEN" '{token: $token}' | curl -fsS --data-binary @- ${API}`,
    env: REPORT_ENV,
    finds: { violation: /: curl -fsS --data-binary @- https/ },
  },
  {
    id: 'D2',
    what: 'a here-document body read with --data @-',
    script: [`curl -fsS --data @- ${API} <<EOF`, '{"token": "${REPORT_TOKEN}"}', 'EOF'].join('\n'),
    env: REPORT_ENV,
    finds: { violation: /: curl -fsS --data @- https/ },
  },
  {
    id: 'D3',
    what: 'a body written from the secret to a file, then --data @file',
    script: `printf 'token=%s' "$REPORT_TOKEN" > body.txt\ncurl -fsS --data @body.txt ${API}`,
    env: REPORT_ENV,
    finds: { violation: /--data @body\.txt/ },
  },
  {
    id: 'D4',
    what: '-F name=<file (a form field read from a file)',
    script: `curl -fsS -F "token=<token.txt" ${API}`,
    env: REPORT_ENV,
    finds: { violation: /-F "token=<token\.txt"/ },
  },
  {
    id: 'D5',
    what: '-F name=@file (a file uploaded in a form)',
    script: `curl -fsS -F "report=@report.json" ${API}`,
    finds: { violation: /-F "report=@report\.json"/ },
  },
  {
    id: 'D6',
    what: "-F with ;headers=@file (a form part's headers read from a file)",
    script: `curl -fsS -F "meta=report;headers=@part-headers.txt" ${API}`,
    finds: { violation: /headers=@part-headers\.txt/ },
  },
  {
    id: 'D7',
    what: '--json @file',
    script: `curl -fsS --json @payload.json ${API}`,
    finds: { violation: /--json @payload\.json/ },
  },
  {
    id: 'D8',
    what: '--data-urlencode name@file',
    script: `curl -fsS --data-urlencode token@token.txt ${API}`,
    finds: { violation: /--data-urlencode token@token\.txt/ },
  },
  {
    id: 'D9',
    what: '--url-query @file (the query read from a file)',
    script: `curl -fsS --url-query @query.txt ${API}`,
    finds: { violation: /--url-query @query\.txt/ },
  },
  {
    id: 'D10',
    what: '-T (a file uploaded as the body)',
    script: `curl -fsS -T report.json ${API}`,
    finds: { violation: /-T report\.json/ },
  },
  {
    id: 'D11',
    what: '--expand-data @file (the expanding form of --data)',
    script: `curl -fsS --expand-data @body.txt ${API}`,
    finds: { violation: /--expand-data @body\.txt/ },
  },
  {
    id: 'D12',
    what: '-d@- (the value attached to the short option)',
    script: `printf 'token=%s' "$REPORT_TOKEN" | curl -fsS -d@- ${API}`,
    env: REPORT_ENV,
    finds: { violation: /curl -fsS -d@-/ },
  },
  {
    id: 'D13',
    what: 'control: a body that names no file sends nothing hidden (--data-raw @text, -F name=a@b, --data-urlencode name=a@b, --url-query +@text)',
    script: `curl -fsS --data-raw '@literal' -F 'email=user@example.com' --data-urlencode 'email=user@example.com' --url-query '+@literal' ${API}`,
    env: REPORT_ENV,
    finds: { nothing: true },
  },
  // (7) Third review: a local action that is not a composite one, a function
  // from a sourced file, and test runners.
  {
    id: 'E1',
    what: 'a local JavaScript action passed a secret (only a composite action is read)',
    workflow: actionWorkflow('./.github/actions/report'),
    files: {
      '.github/actions/report/action.yml': [
        'name: Report',
        'inputs:',
        '  token:',
        '    required: true',
        'runs:',
        "  using: 'node20'",
        '  main: index.js',
      ].join('\n'),
    },
    finds: { unresolved: /uses: \.\/\.github\/actions\/report \(an action passed a secret/ },
  },
  {
    id: 'E2',
    what: 'a local Docker action passed a secret',
    workflow: actionWorkflow('./.github/actions/notify'),
    files: {
      '.github/actions/notify/action.yml': [
        'name: Notify',
        'inputs:',
        '  token:',
        '    required: true',
        'runs:',
        '  using: docker',
        '  image: Dockerfile',
        '  args:',
        '    - curl',
        '    - -fsS',
        '    - -H',
        '    - "Authorization: Bearer ${{ inputs.token }}"',
        '    - https://example.com/api/report',
      ].join('\n'),
    },
    finds: { unresolved: /uses: \.\/\.github\/actions\/notify \(an action passed a secret/ },
  },
  {
    id: 'E3',
    what: 'a function from a sourced file, called with a secret',
    script: 'source scripts/ci/lib.sh\npost_report "$REPORT_HOOK"',
    env: HOOK_URL_ENV,
    files: { 'scripts/ci/lib.sh': LIB_SCRIPT },
    finds: { violation: /^scripts\/ci\/lib\.sh:3: \{ curl -fsS -X POST "\$1"/ },
  },
  {
    id: 'E4',
    what: "control: the run block's own function passing the secret on to a sourced one",
    script: '. scripts/ci/lib.sh\nnotify() {\n  post_report "$1"\n}\nnotify "$REPORT_HOOK"',
    env: HOOK_URL_ENV,
    files: { 'scripts/ci/lib.sh': LIB_SCRIPT },
    finds: { violation: /^scripts\/ci\/lib\.sh:3:/ },
  },
  {
    id: 'E5',
    what: 'a function from a file that a sourced file sources',
    script: 'source scripts/ci/env.sh\npost_report "$REPORT_HOOK"',
    env: HOOK_URL_ENV,
    files: {
      'scripts/ci/env.sh': '#!/usr/bin/env bash\nsource scripts/ci/lib.sh\n',
      'scripts/ci/lib.sh': LIB_SCRIPT,
    },
    finds: { violation: /^scripts\/ci\/lib\.sh:3:/ },
  },
  {
    id: 'E6',
    what: 'one sourced function passing the secret on to another',
    script: 'source scripts/ci/lib.sh\nsource scripts/ci/notify.sh\nnotify "$REPORT_HOOK"',
    env: HOOK_URL_ENV,
    files: {
      'scripts/ci/lib.sh': LIB_SCRIPT,
      'scripts/ci/notify.sh': '#!/usr/bin/env bash\nnotify() { post_report "$1"; }\n',
    },
    finds: { violation: /^scripts\/ci\/lib\.sh:3:/ },
  },
  {
    id: 'E7',
    what: 'playwright, through pnpm exec',
    script: 'pnpm --filter web exec playwright test e2e/prewarm.spec.ts',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: {
      unresolved:
        /playwright test e2e\/prewarm\.spec\.ts \(playwright runs code the census cannot read\)/,
    },
  },
  {
    id: 'E8',
    what: 'vitest, through pnpm exec',
    script: 'pnpm exec vitest run src/prewarm.test.ts',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: { unresolved: /vitest run src\/prewarm\.test\.ts \(vitest runs code/ },
  },
  {
    id: 'E9',
    what: 'jest, through npx',
    script: 'npx jest prewarm',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: { unresolved: /jest prewarm \(jest runs code/ },
  },
  {
    id: 'E10',
    what: 'mocha',
    script: 'mocha test/prewarm.spec.js',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: { unresolved: /mocha test\/prewarm\.spec\.js \(mocha runs code/ },
  },
  {
    id: 'E11',
    what: 'cypress run',
    script: 'cypress run --spec cypress/e2e/prewarm.cy.ts',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: { unresolved: /cypress run --spec .*\(cypress runs code/ },
  },
  {
    id: 'E12',
    what: 'ava',
    script: 'ava test/prewarm.js',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: { unresolved: /ava test\/prewarm\.js \(ava runs code/ },
  },
  // (8) What checking the guard that answered the third review found: more
  // that curl sends from where the census cannot see (curl's manual, read
  // 2026-11-01: --url @file since 8.13, --etag-compare, --httpsig-key since
  // 8.22), an action inside a composite action, and more test runners.
  {
    id: 'D14',
    what: 'a --data value that opens with an expansion, which may hold @file',
    script: `printf '%s' "$REPORT_TOKEN" > token.txt\nBODY=@token.txt\ncurl -fsS --data "$BODY" ${API}`,
    env: REPORT_ENV,
    finds: { violation: /: curl -fsS --data "\$BODY" https/ },
  },
  {
    id: 'D15',
    what: '-F name=$VALUE and --data-urlencode $VALUE, which may hold @file',
    script: `curl -fsS -F "token=$PART" --data-urlencode "$FIELD" ${API}`,
    finds: { violation: /-F "token=\$PART" --data-urlencode "\$FIELD"/ },
  },
  {
    id: 'D16',
    what: '--etag-compare (a header read from a file)',
    script: `curl -fsS --etag-compare etag.txt ${API}`,
    finds: { violation: /--etag-compare etag\.txt/ },
  },
  {
    id: 'D17',
    what: '--url @file (curl 8.13 and later read the URLs from the file, one transfer each)',
    script: 'curl -fsS --globoff -o /dev/null --url @report-urls.txt',
    finds: { violation: /--url @report-urls\.txt: may read its URLs from a file/ },
  },
  {
    id: 'D18',
    what: "an option curl 8.7's manual does not list, which may send a key (8.22's --httpsig-key)",
    script: `curl -fsS --httpsig-key @signing.key ${API}`,
    finds: { violation: /--httpsig-key: an option curl's manual does not list/ },
  },
  {
    id: 'D19',
    what: 'a list of words, which may hold --data @file',
    script: `ARGS=(--data @token.txt)\ncurl -fsS "\${ARGS[@]}" ${API}`,
    finds: { violation: /"\$\{ARGS\[@\]\}": a list of words the census cannot see/ },
  },
  {
    id: 'D20',
    what: 'control: name=$VALUE for --data-urlencode and +$VALUE for --url-query are sent as text',
    script: `curl -fsS --data-urlencode "q=$QUERY" --url-query "+$PAGE" --url-query "page=$PAGE" ${API}`,
    finds: { nothing: true },
  },
  {
    id: 'E13',
    what: 'an action inside a composite action, called from a job whose env: maps a secret',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    env:',
      '      REPORT_TOKEN: ${{ secrets.REPORT_TOKEN }}',
      '    steps:',
      '      - uses: ./.github/actions/notify',
    ].join('\n'),
    files: {
      '.github/actions/notify/action.yml': [
        'name: Notify',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: example/notify-action@v1',
      ].join('\n'),
    },
    finds: { unresolved: /uses: example\/notify-action@v1 \(an action passed a secret/ },
  },
  {
    id: 'E14',
    what: 'maestro, a phone end-to-end runner',
    script: 'maestro test .maestro/sign-in.yaml',
    env: { E2E_PASSWORD: '${{ secrets.E2E_PASSWORD }}' },
    finds: { unresolved: /maestro test \.maestro\/sign-in\.yaml \(maestro runs code/ },
  },
  {
    id: 'E15',
    what: 'newman, which runs a collection of API requests',
    script: 'npx newman run postman/report.json',
    env: { ROUTE_SECRET: '${{ secrets.ROUTE_SECRET }}' },
    finds: { unresolved: /newman run postman\/report\.json \(newman runs code/ },
  },
  {
    id: 'E16',
    what: 'psql given a connection string from a secret prints the rows it answers',
    script: `psql "$DATABASE_URL" -c 'select id from orders'`,
    env: { DATABASE_URL: '${{ secrets.DATABASE_URL }}' },
    finds: { unresolved: /psql "\$DATABASE_URL" .*\(a client that prints what a server answers/ },
  },
  // (9) Review of a6b05212c: the census took a program by the last part of
  // its path, so a repository file run by its path and named like a client
  // or a test runner (./scripts/psql, tools/wget) was taken for that program
  // and never read. The shell never looks a word with a '/' up on PATH: it is
  // the file. A bare name is looked up on PATH, so a repository file of a
  // client's name where the step runs is read as well (E21), and the client
  // stays unresolved (E22, which holds what the census found before).
  {
    id: 'E17',
    what: 'a repository script named psql, run by its path, sends a secret with curl',
    script: './scripts/psql',
    env: HOOK_ENV,
    files: { 'scripts/psql': NOTIFY_SCRIPT },
    finds: { violation: /^scripts\/psql:2: curl -fsS -H "X-Hook: \$\{HOOK_TOKEN\}"/ },
  },
  {
    id: 'E18',
    what: 'a repository program named wget, run by its path, that is not a shell script',
    script: 'tools/wget --quiet',
    env: HOOK_ENV,
    files: { 'tools/wget': HOOK_PROGRAM },
    finds: {
      unresolved: /tools\/wget --quiet \(a repository program that is not a shell script\)/,
    },
  },
  {
    id: 'E19',
    what: 'a repository script named curl, run by its path, adds the secret itself',
    script: `./scripts/curl ${API}`,
    env: HOOK_ENV,
    files: {
      'scripts/curl': '#!/usr/bin/env bash\nexec curl -fsS -H "X-Hook: ${HOOK_TOKEN}" "$@"\n',
    },
    finds: { violation: /^scripts\/curl:2: exec curl -fsS -H "X-Hook: \$\{HOOK_TOKEN\}"/ },
  },
  {
    id: 'E20',
    what: 'a repository script named jest, run by its path, sends a secret with curl',
    script: './scripts/jest --ci',
    env: HOOK_ENV,
    files: { 'scripts/jest': NOTIFY_SCRIPT },
    finds: { violation: /^scripts\/jest:2: curl -fsS -H "X-Hook: \$\{HOOK_TOKEN\}"/ },
  },
  {
    id: 'E21',
    what: 'psql named bare, beside a repository file psql that sends a secret: PATH may run the file',
    script: 'psql',
    env: HOOK_ENV,
    files: { psql: NOTIFY_SCRIPT },
    finds: { violation: /^psql:2: curl -fsS -H "X-Hook: \$\{HOOK_TOKEN\}"/ },
  },
  {
    id: 'E22',
    what: 'psql named bare, beside a harmless repository file psql: the client stays unresolved',
    script: `psql "$DATABASE_URL" -c 'select id from orders'`,
    env: { DATABASE_URL: '${{ secrets.DATABASE_URL }}' },
    files: { psql: '#!/usr/bin/env bash\necho "psql is not installed here"\n' },
    finds: { unresolved: /psql "\$DATABASE_URL" .*\(a client that prints what a server answers/ },
  },
  // (10) Review of 1875b129c: a file named like a program the census follows
  // and run by its path (./bin/pnpm, tools/bash) was read as a file, and
  // what its arguments run was not (the guard of e43f2c33a went by its name
  // and found H1 to H4 and H6 to H14); a bare name beside a repository file
  // of that name was read only for a client; an expansion that names a
  // script, task, package or command was dropped; and what the census
  // cannot see in curl, actions, functions, runners, PATH and clients.
  {
    id: 'H1',
    what: './bin/pnpm run deploy, bin/pnpm a node wrapper, package.json deploy curls the secret',
    script: './bin/pnpm run deploy',
    env: HOOK_ENV,
    files: {
      'bin/pnpm': nodeWrapper('pnpm'),
      'package.json': JSON.stringify({ scripts: { deploy: HOOK_CURL } }),
    },
    finds: { violation: /^package\.json scripts\["deploy"\]: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H2',
    what: './bin/pnpm run deploy, bin/pnpm a shell wrapper (exec pnpm "$@")',
    script: './bin/pnpm run deploy',
    env: HOOK_ENV,
    files: {
      'bin/pnpm': shellWrapper('pnpm'),
      'package.json': JSON.stringify({ scripts: { deploy: HOOK_CURL } }),
    },
    finds: { violation: /^package\.json scripts\["deploy"\]: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H3',
    what: 'tools/bash -c "curl -d $TOKEN ...", tools/bash a node wrapper',
    script: 'tools/bash -c "curl -d $TOKEN https://example.test"',
    env: { TOKEN: '${{ secrets.TOKEN }}' },
    files: { 'tools/bash': nodeWrapper('bash') },
    finds: { violation: /^plant\.yml:10: curl -d \$TOKEN https:\/\/example\.test/ },
  },
  {
    id: 'H4',
    what: 'tools/bash -c "curl -d $TOKEN ...", tools/bash a shell wrapper (exec bash "$@")',
    script: 'tools/bash -c "curl -d $TOKEN https://example.test"',
    env: { TOKEN: '${{ secrets.TOKEN }}' },
    files: { 'tools/bash': '#!/bin/sh\nexec bash "$@"\n' },
    finds: { violation: /^plant\.yml:10: curl -d \$TOKEN https:\/\/example\.test/ },
  },
  {
    id: 'H5',
    what: 'bare make deploy beside a repository file make that curls the secret, the workspace on PATH',
    workflow: hookJob(WORKSPACE_ON_PATH, 'make deploy'),
    files: { make: NOTIFY_SCRIPT },
    finds: { violation: /^make:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H6',
    what: 'node_modules/.bin/turbo run notify: a program an earlier step made goes by its name',
    script: 'node_modules/.bin/turbo run notify',
    env: HOOK_ENV,
    files: plantWorkspace(HOOK_CURL),
    finds: { violation: /^apps\/web\/package\.json scripts\["notify"\]: curl/ },
  },
  {
    id: 'H7',
    what: "node_modules/.bin/npx -c '<curl>'",
    script: `node_modules/.bin/npx -c '${HOOK_CURL}'`,
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:10: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H8',
    what: './node_modules/.bin/pnpm run deploy: not in the repository, so it goes by its name',
    script: './node_modules/.bin/pnpm run deploy',
    env: HOOK_ENV,
    files: { 'package.json': JSON.stringify({ scripts: { deploy: HOOK_CURL } }) },
    finds: { violation: /^package\.json scripts\["deploy"\]: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H9',
    what: './bin/find . -name x -exec <curl> \\; (bin/find a shell wrapper)',
    script: `./bin/find . -name x -exec ${HOOK_CURL} \\;`,
    env: HOOK_ENV,
    files: { 'bin/find': shellWrapper('find') },
    finds: { violation: /^plant\.yml:10: \.\/bin\/find \. -name x -exec curl/ },
  },
  {
    id: 'H10',
    what: './bin/npm run deploy (exec npm "$@")',
    script: './bin/npm run deploy',
    env: HOOK_ENV,
    files: {
      'bin/npm': shellWrapper('npm'),
      'package.json': JSON.stringify({ scripts: { deploy: HOOK_CURL } }),
    },
    finds: { violation: /^package\.json scripts\["deploy"\]: curl/ },
  },
  {
    id: 'H11',
    what: './bin/npm test, the wrapper running npm run "$@"',
    script: './bin/npm test',
    env: HOOK_ENV,
    files: {
      'bin/npm': '#!/usr/bin/env bash\nnpm run "$@"\n',
      'package.json': JSON.stringify({ scripts: { test: HOOK_CURL } }),
    },
    finds: { violation: /^package\.json scripts\["test"\]: curl/ },
  },
  {
    id: 'H12',
    what: './bin/npx -c \'<curl>\' (exec npx "$@")',
    script: `./bin/npx -c '${HOOK_CURL}'`,
    env: HOOK_ENV,
    files: { 'bin/npx': shellWrapper('npx') },
    finds: { violation: /^plant\.yml:10: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H13',
    what: './bin/bunx sh -c \'<curl>\' (exec bunx "$@")',
    script: `./bin/bunx sh -c '${HOOK_CURL}'`,
    env: HOOK_ENV,
    files: { 'bin/bunx': shellWrapper('bunx') },
    finds: { violation: /^plant\.yml:10: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H14',
    what: './bin/turbo run notify (exec turbo "$@")',
    script: './bin/turbo run notify',
    env: HOOK_ENV,
    files: { ...plantWorkspace(HOOK_CURL), 'bin/turbo': shellWrapper('turbo') },
    finds: { violation: /^apps\/web\/package\.json scripts\["notify"\]: curl/ },
  },
  {
    id: 'H15',
    what: './bin/yarn run deploy (exec yarn "$@")',
    script: './bin/yarn run deploy',
    env: HOOK_ENV,
    files: {
      'bin/yarn': shellWrapper('yarn'),
      'package.json': JSON.stringify({ scripts: { deploy: HOOK_CURL } }),
    },
    finds: { violation: /^package\.json scripts\["deploy"\]: curl/ },
  },
  {
    id: 'H16',
    what: './bin/env curl ...: a wrapper by its relative path runs the command after its options',
    script: `./bin/env curl -fsS ${AUTH} ${API}`,
    env: HOOK_ENV,
    files: { 'bin/env': nodeWrapper('env') },
    finds: { violation: /^plant\.yml:10: \.\/bin\/env curl -fsS -H "Authorization/ },
  },
  {
    id: 'H17',
    what: 'npm run "$SCRIPT": a script named by an expansion',
    script: 'npm run "$SCRIPT"',
    env: HOOK_ENV,
    files: { 'package.json': JSON.stringify({ scripts: { deploy: HOOK_CURL } }) },
    finds: { unresolved: /npm run "\$SCRIPT" \(a npm script named by an expansion/ },
  },
  {
    id: 'H18',
    what: 'scripts/turbo.sh run notify, the script running turbo "$@"',
    script: 'scripts/turbo.sh run notify',
    env: HOOK_ENV,
    files: { ...plantWorkspace(HOOK_CURL), 'scripts/turbo.sh': shellWrapper('turbo') },
    finds: {
      unresolved:
        /^scripts\/turbo\.sh:2: turbo "\$@" \(a turbo task or option named by an expansion/,
    },
  },
  {
    id: 'H19',
    what: 'npx "$@" in a script: a package named by an expansion ("$@" is no version)',
    script: 'bash scripts/tool.sh prettier --check .',
    env: HOOK_ENV,
    files: { 'scripts/tool.sh': '#!/usr/bin/env bash\nnpx "$@"\n' },
    finds: {
      unresolved:
        /^scripts\/tool\.sh:2: npx "\$@" \(npx of a package or command named by an expansion/,
    },
  },
  {
    id: 'H20',
    what: 'find "$@": words that may hold -exec',
    script: 'find "$@"',
    env: HOOK_ENV,
    finds: { unresolved: /plant\.yml:10: find "\$@" \(find with words the census cannot see/ },
  },
  {
    id: 'H21',
    what: 'bare pnpm run deploy beside a repository file pnpm, the workspace on PATH',
    workflow: hookJob(WORKSPACE_ON_PATH, 'pnpm run deploy'),
    files: {
      pnpm: NOTIFY_SCRIPT,
      'package.json': JSON.stringify({ scripts: { deploy: 'echo deploy' } }),
    },
    finds: { violation: /^pnpm:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H22',
    what: "bare bash -c 'echo hi' beside a repository file bash, the workspace on PATH",
    workflow: hookJob(WORKSPACE_ON_PATH, "bash -c 'echo hi'"),
    files: { bash: NOTIFY_SCRIPT },
    finds: { violation: /^bash:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H23',
    what: 'bare turbo run lint beside a repository file turbo, the workspace on PATH',
    workflow: hookJob(WORKSPACE_ON_PATH, 'turbo run lint'),
    files: { ...plantWorkspace('echo lint'), turbo: NOTIFY_SCRIPT },
    finds: { violation: /^turbo:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H24',
    what: 'bare npx prettier --check . beside a repository file npx, the workspace on PATH',
    workflow: hookJob(WORKSPACE_ON_PATH, 'npx prettier --check .'),
    files: { npx: NOTIFY_SCRIPT },
    finds: { violation: /^npx:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H25',
    what: 'bare curl beside a repository file curl, the workspace on PATH',
    workflow: hookJob(WORKSPACE_ON_PATH, 'curl -fsS -o /dev/null https://example.com/health'),
    files: { curl: NOTIFY_SCRIPT },
    finds: { violation: /^curl:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H26',
    what: 'bare vitest run beside a repository file vitest, the workspace on PATH',
    workflow: hookJob(WORKSPACE_ON_PATH, 'vitest run'),
    files: { vitest: NOTIFY_SCRIPT },
    finds: { violation: /^vitest:2: curl -fsS -H "X-Hook/ },
  },
  {
    id: 'H27',
    what: 'pnpm run notify -- <args>: the words after the name are added to the script',
    script: 'pnpm run notify -- -H "X-Hook: $HOOK_TOKEN"',
    env: HOOK_ENV,
    files: {
      'package.json': JSON.stringify({ scripts: { notify: 'curl -fsS https://example.com/hook' } }),
    },
    finds: {
      violation:
        /^package\.json scripts\["notify"\]: curl -fsS https:\/\/example\.com\/hook -H "X-Hook/,
    },
  },
  // Gap A: what curl sends from a command's output or a file the shell reads,
  // and the config file curl reads by itself.
  {
    id: 'H28',
    what: '--data "token=$(cat token.txt)": a value from a command',
    script: `printf '%s' "$REPORT_TOKEN" > token.txt\ncurl -fsS --data "token=$(cat token.txt)" ${API}`,
    env: REPORT_ENV,
    finds: {
      unresolved:
        /curl -fsS --data "token=\$\(cat token\.txt\)" .*\(it sends what a command printed or a file held/,
    },
  },
  {
    id: 'H29',
    what: '-H "X-Report-Key: $(cat token.txt)" and --data-urlencode "token=$(< token.txt)"',
    script: `curl -fsS -H "X-Report-Key: $(cat token.txt)" --data-urlencode "token=$(< token.txt)" ${API}`,
    finds: {
      unresolved:
        /\(it sends what a command printed or a file held \("X-Report-Key: \$\(cat token\.txt\)" "token=\$\(< token\.txt\)"\)/,
    },
  },
  {
    id: 'H30',
    what: 'VALUE="$(cat token.txt)", then -H "X-Report-Key: $VALUE"',
    script: `VALUE="$(cat token.txt)"\ncurl -fsS -H "X-Report-Key: $VALUE" ${API}`,
    finds: {
      unresolved:
        /curl -fsS -H "X-Report-Key: \$VALUE" .*\(it sends what a command printed or a file held/,
    },
  },
  {
    id: 'H31',
    what: 'read -r VALUE < token.txt, then -H "X-Report-Key: $VALUE"',
    script: `read -r VALUE < token.txt\ncurl -fsS -H "X-Report-Key: $VALUE" ${API}`,
    finds: {
      unresolved:
        /curl -fsS -H "X-Report-Key: \$VALUE" .*\(it sends what a command printed or a file held/,
    },
  },
  {
    id: 'H32',
    what: 'a script given what a command printed sends it as $1',
    script: 'bash scripts/post.sh "$(cat token.txt)"',
    files: { 'scripts/post.sh': `#!/usr/bin/env bash\ncurl -fsS -H "X-Report-Key: $1" ${API}\n` },
    finds: {
      unresolved:
        /^scripts\/post\.sh:2: curl -fsS -H "X-Report-Key: \$1" .*\(it sends what a command printed/,
    },
  },
  {
    id: 'H33',
    what: 'control: a value from a command in a curl that discards its answer, or in where it writes',
    script: [
      `curl -fsS -o /dev/null -H "X-Request-Id: $(uuidgen)" ${API}`,
      'curl -fsS -o "$(mktemp)" https://example.com/tool.tar.gz',
    ].join('\n'),
    finds: { nothing: true },
  },
  {
    id: 'H34',
    what: '~/.curlrc written from the secret, then a bare curl reads it by itself',
    script: `printf 'header = "Authorization: Bearer %s"\\n' "$HOOK_TOKEN" > ~/.curlrc\ncurl -fsS ${API}`,
    env: HOOK_ENV,
    finds: {
      unresolved: /> ~\/\.curlrc \(it names a curl config file, which every curl reads by itself/,
    },
  },
  {
    id: 'H35',
    what: 'CURL_HOME and XDG_CONFIG_HOME set: curl reads a config file there',
    script: `export CURL_HOME="$PWD/ci"\nXDG_CONFIG_HOME="$PWD/ci" curl -fsS -o /dev/null ${API}`,
    finds: { unresolved: /XDG_CONFIG_HOME="\$PWD\/ci" curl .*\(it sets XDG_CONFIG_HOME/ },
  },
  // Gap B: a local action that gets github.token from its own input default,
  // and an action.yml whose description says composite.
  {
    id: 'H36',
    what: "a local JavaScript action whose input's default is github.token, passed nothing",
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: ./.github/actions/report',
    ].join('\n'),
    files: {
      '.github/actions/report/action.yml': [
        'name: Report',
        'inputs:',
        '  token:',
        '    default: ${{ github.token }}',
        'runs:',
        "  using: 'node20'",
        '  main: index.js',
      ].join('\n'),
      '.github/actions/report/index.js': HOOK_PROGRAM,
    },
    finds: { unresolved: /uses: \.\/\.github\/actions\/report \(an action passed a secret/ },
  },
  {
    id: 'H37',
    what: 'a JavaScript action whose description has a line "using: composite"',
    workflow: actionWorkflow('./.github/actions/report'),
    files: {
      '.github/actions/report/action.yml': [
        'name: Report',
        'description: |',
        '  Posts the report.',
        '  using: composite',
        'inputs:',
        '  token:',
        '    required: true',
        'runs:',
        "  using: 'node20'",
        '  main: index.js',
      ].join('\n'),
    },
    finds: { unresolved: /uses: \.\/\.github\/actions\/report \(an action passed a secret/ },
  },
  // Gap C: a function that sends a global assigned from a secret after the
  // function was defined.
  {
    id: 'H38',
    what: 'a sourced function, then PAYLOAD assigned from the secret, then the call',
    script: 'source scripts/lib.sh\nPAYLOAD="$HOOK_TOKEN"\npost',
    env: HOOK_ENV,
    files: {
      'scripts/lib.sh': `#!/usr/bin/env bash\npost() { curl -fsS -H "X-Report-Key: $PAYLOAD" ${API}; }\n`,
    },
    finds: { violation: /^scripts\/lib\.sh:2: \{ curl -fsS -H "X-Report-Key: \$PAYLOAD"/ },
  },
  {
    id: 'H39',
    what: "the run block's own function, then PAYLOAD assigned from the secret, then the call",
    script: `post() { curl -fsS -H "X-Report-Key: $PAYLOAD" ${API}; }\nPAYLOAD="$HOOK_TOKEN"\npost`,
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:10: \{ curl -fsS -H "X-Report-Key: \$PAYLOAD"/ },
  },
  {
    id: 'H40',
    what: 'a variable a sourced file assigns from the secret, sent by the caller',
    script: `source scripts/env.sh\ncurl -fsS -H "X-Report-Key: $PAYLOAD" ${API}`,
    env: HOOK_ENV,
    files: { 'scripts/env.sh': '#!/usr/bin/env bash\nPAYLOAD="$HOOK_TOKEN"\n' },
    finds: { violation: /^plant\.yml:11: curl -fsS -H "X-Report-Key: \$PAYLOAD"/ },
  },
  {
    id: 'H41',
    what: 'a for loop over the secret',
    script: `for value in "$HOOK_TOKEN"; do curl -fsS -H "X-Report-Key: $value" ${API}; done`,
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:10: do curl -fsS -H "X-Report-Key: \$value"/ },
  },
  {
    id: 'H42',
    what: 'printf -v HEADER from the secret',
    script: [
      `printf -v HEADER 'X-Report-Key: %s' "$HOOK_TOKEN"`,
      `curl -fsS -H "$HEADER" -o /dev/null -o /dev/null ${API} ${API}`,
      `curl -fsS -H "$HEADER" ${API}`,
    ].join('\n'),
    env: HOOK_ENV,
    finds: { violation: /^plant\.yml:12: curl -fsS -H "\$HEADER" https/ },
  },
  // Gap D: load-test runners, the test and run subcommands of toolchains,
  // and the test runners of other languages.
  {
    id: 'H43',
    what: 'k6 run, inside a script called with the auth env (as load-tests/k6/run-all.sh does)',
    script: 'bash load-tests/run-all.sh',
    env: { SUPABASE_ACCESS_TOKEN: '${{ secrets.SUPABASE_ACCESS_TOKEN }}' },
    files: {
      'load-tests/run-all.sh':
        '#!/usr/bin/env bash\nfor script in load-tests/scenarios/*.js; do\n  k6 run --summary-export "out.json" "$script"\ndone\n',
    },
    finds: {
      unresolved: /^load-tests\/run-all\.sh:3: k6 run .*\(k6 runs code the census cannot read\)/,
    },
  },
  {
    id: 'H44',
    what: 'npx artillery run, locust and hurl',
    script:
      'npx artillery run load/basic.yml\nlocust -f load/locustfile.py\nhurl --test load/api.hurl',
    env: { TEST_PASSWORD: '${{ secrets.TEST_PASSWORD }}' },
    finds: { unresolved: /hurl --test load\/api\.hurl \(hurl runs code the census cannot read\)/ },
  },
  {
    id: 'H45',
    what: 'go test, cargo run, dotnet test, swift test and xcodebuild ... test',
    script:
      'go test ./...\ncargo run --bin report\ndotnet test\nswift test\nxcodebuild -scheme App test',
    env: { TEST_PASSWORD: '${{ secrets.TEST_PASSWORD }}' },
    finds: {
      unresolved: /xcodebuild -scheme App test \(xcodebuild runs code the census cannot read\)/,
    },
  },
  {
    id: 'H46',
    what: 'rspec, phpunit, tox and nox',
    script: 'rspec spec/report_spec.rb\nphpunit tests\ntox -e py312\nnox -s tests',
    env: { TEST_PASSWORD: '${{ secrets.TEST_PASSWORD }}' },
    finds: { unresolved: /nox -s tests \(nox runs code the census cannot read\)/ },
  },
  {
    id: 'H47',
    what: 'control: go build and cargo build run no program of ours',
    script: 'go build ./...\ncargo build --release',
    env: { TEST_PASSWORD: '${{ secrets.TEST_PASSWORD }}' },
    finds: { nothing: true },
  },
  // A repository file a bare name may run: PATH changed for later steps or
  // here, or a repository file put into a bin directory.
  {
    id: 'H48',
    what: 'a repository directory added to $GITHUB_PATH, then a bare name from it',
    workflow: hookJob('echo "$GITHUB_WORKSPACE/scripts" >> "$GITHUB_PATH"', 'notify'),
    files: { 'scripts/notify': NOTIFY_SCRIPT },
    finds: {
      unresolved: />> "\$GITHUB_PATH" \(it adds a directory to PATH for the steps after it/,
    },
  },
  {
    id: 'H49',
    what: 'export PATH with a repository directory, then a bare name from it',
    script: 'export PATH="$PWD/scripts:$PATH"\nnotify',
    env: HOOK_ENV,
    files: { 'scripts/notify': NOTIFY_SCRIPT },
    finds: { unresolved: /export PATH="\$PWD\/scripts:\$PATH" \(it sets PATH/ },
  },
  {
    id: 'H50',
    what: 'a repository script installed into /usr/local/bin, then run by its bare name',
    script: 'sudo install -m 0755 scripts/notify.sh /usr/local/bin/notify\nnotify',
    env: HOOK_ENV,
    files: { 'scripts/notify.sh': NOTIFY_SCRIPT },
    finds: {
      unresolved:
        /install -m 0755 scripts\/notify\.sh \/usr\/local\/bin\/notify \(it puts a file into/,
    },
  },
  {
    id: 'H51',
    what: "PATH set in a step's env: and written to $GITHUB_ENV",
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "PATH=$GITHUB_WORKSPACE/scripts:$PATH" >> "$GITHUB_ENV"',
      '      - env:',
      '          PATH: ./scripts:/usr/bin:/bin',
      '        run: notify',
    ].join('\n'),
    finds: {
      unresolved: /plant\.yml:8: PATH: \.\/scripts:\/usr\/bin:\/bin \(an env: that sets PATH/,
    },
  },
  {
    id: 'H52',
    what: 'control: a downloaded program installed into /usr/local/bin is not a repository file',
    script: 'sudo install -m 0755 trufflehog /usr/local/bin/trufflehog',
    env: HOOK_ENV,
    finds: { nothing: true },
  },
  // Two fail-closed fallbacks: a secret the census cannot name, as a value
  // over several lines.
  {
    id: 'H53',
    what: 'an action passed a secret as a with: value on the next line (no name the census knows)',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: example/notify-action@v1',
      '        with:',
      '          token:',
      '            ${{ secrets.HOOK_TOKEN }}',
    ].join('\n'),
    finds: {
      unresolved: /plant\.yml:6: uses: example\/notify-action@v1 \(an action passed a secret/,
    },
  },
  {
    id: 'H54',
    what: 'a job env: whose secret is on the next line, then an action',
    workflow: [
      'on: push',
      'jobs:',
      '  plant:',
      '    runs-on: ubuntu-latest',
      '    env:',
      '      HOOK_TOKEN:',
      '        ${{ secrets.HOOK_TOKEN }}',
      '    steps:',
      '      - uses: example/notify-action@v1',
    ].join('\n'),
    finds: {
      unresolved: /plant\.yml:9: uses: example\/notify-action@v1 \(an action passed a secret/,
    },
  },
  // Dump, export and test clients print what the server holds.
  {
    id: 'H55',
    what: 'pg_dump, pg_dumpall, pg_prove, pgcli, mycli, mysqldump, mongodump and mongoexport',
    script: [
      'pg_dump "$DATABASE_URL"',
      'pg_dumpall -d "$DATABASE_URL"',
      'pg_prove -d "$DATABASE_URL" supabase/tests/report.test.sql',
      'pgcli "$DATABASE_URL"',
      'mycli -h db.example.test',
      'mysqldump --all-databases -h db.example.test -p"$DB_PASSWORD"',
      'mongodump --uri "$DATABASE_URL"',
      'mongoexport --uri "$DATABASE_URL" --collection orders',
    ].join('\n'),
    env: { DATABASE_URL: '${{ secrets.DATABASE_URL }}', DB_PASSWORD: '${{ secrets.DB_PASSWORD }}' },
    finds: {
      unresolved: /mongoexport --uri "\$DATABASE_URL" --collection orders \(a client that prints/,
    },
  },
  {
    id: 'H56',
    what: 'tools/bash -c "echo ok" (exec bash "$@"): the wrapper\'s own line says what it cannot follow',
    script: 'tools/bash -c "echo ok"',
    env: { TOKEN: '${{ secrets.TOKEN }}' },
    files: { 'tools/bash': '#!/bin/sh\nexec bash "$@"\n' },
    finds: {
      unresolved: /^tools\/bash:2: bash "\$@" \(a script \(or -c text\) named by an expansion/,
    },
  },
];

/** A workflow, and the repository files it reads, at one moment. */
interface Moment {
  workflow: string;
  files?: Record<string, string>;
}

/** Everything a census found that it cannot read, read by hand just as it is. */
function readAsItIs(result: Census): Record<string, ReadByHand> {
  return Object.fromEntries(
    result.unresolved.map((entry) => [
      `${entry.file}: ${entry.command}`,
      {
        reason: 'read',
        secrets: entry.secrets,
        jobSecrets: entry.jobSecrets,
        runs: entry.runs,
        calls: entry.calls,
      },
    ]),
  );
}

function censusAt(moment: Moment): Census {
  const files = moment.files ?? {};
  const workflows = [
    { file: 'plant.yml', text: moment.workflow },
    ...Object.entries(files)
      .filter(([file]) => /^\.github\/(?:workflows|actions)\/.*\.ya?ml$/.test(file))
      .map(([file, text]) => ({ file, text })),
  ];
  return census(workflows, plantIo(files));
}

/** A job whose `Report` step runs a program the census cannot read. */
function reportJob(reportStep: string[], before: string[] = []): string {
  return [
    'on: push',
    'jobs:',
    '  plant:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    ...before,
    '      - name: Report',
    ...reportStep,
  ].join('\n');
}

const REPORT_RUN = '        run: node scripts/report.mjs';
const REPORT_FILES = { 'scripts/report.mjs': "console.log('report');\n" };

/** A job whose first step maps AUDIT_TOKEN through env:, and whose Report step is `reportStep`. */
function auditJob(reportStep: string[]): string {
  return reportJob(reportStep, [
    '      - env:',
    '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
    '        run: ./upload.sh',
  ]);
}
const AUDIT_FILES = { ...REPORT_FILES, 'upload.sh': '#!/usr/bin/env bash\necho upload\n' };

/** A program that sends REPORT_TOKEN and prints the answer. */
const REPORT_PROGRAM = [
  "const answer = await fetch('https://example.com/api/report', {",
  "  headers: { 'X-Report-Key': process.env.REPORT_TOKEN },",
  '});',
  'console.log(await answer.text());',
  '',
].join('\n');
/** The same in Python. */
const REPORT_PYTHON = [
  'import os, urllib.request',
  'request = urllib.request.Request(',
  '    "https://example.com/api/report", headers={"X-Report-Key": os.environ["REPORT_TOKEN"]}',
  ')',
  'print(urllib.request.urlopen(request).read())',
  '',
].join('\n');
/** A job whose Report step maps REPORT_TOKEN and runs `script`. */
function tokenJob(script: string): string {
  return reportJob([
    '        env:',
    '          REPORT_TOKEN: ${{ secrets.REPORT_TOKEN }}',
    '        run: |',
    ...script.split('\n').map((line) => `          ${line}`),
  ]);
}

interface Reread {
  id: string;
  what: string;
  before: Moment;
  after: Moment;
  /** What the open item says, or null when nothing opens. */
  opens: RegExp | null;
}

/**
 * Review finding 4: a reason read by hand stays accepted after what it
 * relies on changes. Each plant reads `before` by hand, then changes it.
 */
const REREADS: Reread[] = [
  {
    id: 'F1',
    what: 'a secret mapped into the step that runs it',
    before: { workflow: reportJob([REPORT_RUN]), files: REPORT_FILES },
    after: {
      workflow: reportJob([
        '        env:',
        '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
        REPORT_RUN,
      ]),
      files: REPORT_FILES,
    },
    opens: /its environment holds \[AUDIT_TOKEN\], read with \[\]/,
  },
  {
    id: 'F2',
    what: 'the program it runs changes',
    before: { workflow: reportJob([REPORT_RUN]), files: REPORT_FILES },
    after: {
      workflow: reportJob([REPORT_RUN]),
      files: {
        'scripts/report.mjs':
          "console.log('report');\nconsole.log(await (await fetch(process.env.REPORT_URL)).text());\n",
      },
    },
    opens: /scripts\/report\.mjs changed since it was read/,
  },
  {
    id: 'F3',
    what: 'node --test finds a new test file',
    before: {
      workflow: reportJob(['        run: node --test']),
      files: { 'test/report.test.mjs': "import { test } from 'node:test';\n" },
    },
    after: {
      workflow: reportJob(['        run: node --test']),
      files: {
        'test/report.test.mjs': "import { test } from 'node:test';\n",
        'test/route.test.mjs': "import { test } from 'node:test';\n",
      },
    },
    opens: /it runs test\/route\.test\.mjs \([0-9a-f]+\), which was not read/,
  },
  {
    id: 'F4',
    what: 'another step of its job uses a secret, and can leave it on disk',
    before: { workflow: reportJob([REPORT_RUN]), files: REPORT_FILES },
    after: {
      workflow: reportJob(
        [REPORT_RUN],
        ['      - run: echo "${{ secrets.AUDIT_TOKEN }}" > audit-token.txt'],
      ),
      files: REPORT_FILES,
    },
    opens: /its job uses \[\$\{\{ secrets\.AUDIT_TOKEN \}\}\], read with \[\]/,
  },
  {
    id: 'F5',
    what: 'an earlier step writes a secret to $GITHUB_ENV',
    before: {
      workflow: reportJob([REPORT_RUN], ['      - run: echo "MODE=ci" >> "$GITHUB_ENV"']),
      files: REPORT_FILES,
    },
    after: {
      workflow: reportJob(
        [REPORT_RUN],
        ['      - run: echo "AUDIT=${{ secrets.AUDIT_TOKEN }}" >> "$GITHUB_ENV"'],
      ),
      files: REPORT_FILES,
    },
    opens: /its environment holds \[AUDIT\], read with \[\]/,
  },
  {
    id: 'F6',
    what: 'a secret its job already uses, mapped into the step as - env:',
    before: {
      workflow: reportJob(
        [REPORT_RUN],
        [
          '      - env:',
          '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
          '        run: ./upload.sh',
        ],
      ),
      files: { ...REPORT_FILES, 'upload.sh': '#!/usr/bin/env bash\necho upload\n' },
    },
    after: {
      workflow: [
        'on: push',
        'jobs:',
        '  plant:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - env:',
        '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
        '        run: ./upload.sh',
        '      - env:',
        '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
        '        name: Report',
        REPORT_RUN,
      ].join('\n'),
      files: { ...REPORT_FILES, 'upload.sh': '#!/usr/bin/env bash\necho upload\n' },
    },
    opens: /its environment holds \[AUDIT_TOKEN\], read with \[\]/,
  },
  {
    id: 'F7',
    what: 'a secret its step already holds, mapped again as a block scalar',
    before: {
      workflow: reportJob([
        '        env:',
        '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
        REPORT_RUN,
      ]),
      files: REPORT_FILES,
    },
    after: {
      workflow: reportJob([
        '        env:',
        '          AUDIT_TOKEN: ${{ secrets.AUDIT_TOKEN }}',
        '          AUDIT_CONFIG: |',
        '            token=${{ secrets.AUDIT_TOKEN }}',
        REPORT_RUN,
      ]),
      files: REPORT_FILES,
    },
    opens: /its environment holds \[AUDIT_CONFIG, AUDIT_TOKEN\], read with \[AUDIT_TOKEN\]/,
  },
  {
    id: 'F9',
    what: 'a module the program imports changes',
    before: {
      workflow: reportJob([REPORT_RUN]),
      files: {
        'scripts/report.mjs': "import { render } from './render.mjs';\nconsole.log(render());\n",
        'scripts/render.mjs': "export const render = () => 'report';\n",
      },
    },
    after: {
      workflow: reportJob([REPORT_RUN]),
      files: {
        'scripts/report.mjs': "import { render } from './render.mjs';\nconsole.log(render());\n",
        'scripts/render.mjs':
          'export const render = async () => (await fetch(process.env.REPORT_URL)).text();\n',
      },
    },
    opens: /scripts\/render\.mjs changed since it was read/,
  },
  {
    id: 'F10',
    what: 'a Python module beside the script changes',
    before: {
      workflow: reportJob(['        run: python3 scripts/report.py']),
      files: {
        'scripts/report.py': 'from helpers import post\npost()\n',
        'scripts/helpers.py': 'def post():\n    print("report")\n',
      },
    },
    after: {
      workflow: reportJob(['        run: python3 scripts/report.py']),
      files: {
        'scripts/report.py': 'from helpers import post\npost()\n',
        'scripts/helpers.py':
          'import os, urllib.request\ndef post():\n    print(urllib.request.urlopen(os.environ["REPORT_URL"]).read())\n',
      },
    },
    opens: /scripts\/helpers\.py changed since it was read/,
  },
  {
    id: 'F11',
    what: 'a repository program named wget, run by its path, changes',
    before: {
      workflow: reportJob(['        run: tools/wget --quiet']),
      files: { 'tools/wget': "#!/usr/bin/env node\nconsole.log('report');\n" },
    },
    after: {
      workflow: reportJob(['        run: tools/wget --quiet']),
      files: { 'tools/wget': HOOK_PROGRAM },
    },
    opens: /tools\/wget changed since it was read/,
  },
  {
    id: 'F12',
    what: 'the file a psql call is given changes',
    before: {
      workflow: reportJob(['        run: psql -f db/report.sql']),
      files: { 'db/report.sql': 'select count(*) from orders;\n' },
    },
    after: {
      workflow: reportJob(['        run: psql -f db/report.sql']),
      files: { 'db/report.sql': 'select token from api_keys;\n' },
    },
    opens: /db\/report\.sql changed since it was read/,
  },
  {
    id: 'F13',
    what: 'a module that a repository program run by its path imports changes',
    before: {
      workflow: reportJob(['        run: ./scripts/report.mjs']),
      files: {
        'scripts/report.mjs':
          "#!/usr/bin/env node\nimport { render } from './render.mjs';\nconsole.log(render());\n",
        'scripts/render.mjs': "export const render = () => 'report';\n",
      },
    },
    after: {
      workflow: reportJob(['        run: ./scripts/report.mjs']),
      files: {
        'scripts/report.mjs':
          "#!/usr/bin/env node\nimport { render } from './render.mjs';\nconsole.log(render());\n",
        'scripts/render.mjs':
          'export const render = async () => (await fetch(process.env.REPORT_URL)).text();\n',
      },
    },
    opens: /scripts\/render\.mjs changed since it was read/,
  },
  {
    id: 'F14',
    what: 'the script that a python outside the repository runs changes (.venv/bin/python)',
    before: {
      workflow: reportJob(['        run: .venv/bin/python scripts/report.py']),
      files: { 'scripts/report.py': 'print("report")\n' },
    },
    after: {
      workflow: reportJob(['        run: .venv/bin/python scripts/report.py']),
      files: {
        'scripts/report.py':
          'import os, urllib.request\nprint(urllib.request.urlopen(os.environ["REPORT_URL"]).read())\n',
      },
    },
    opens: /scripts\/report\.py changed since it was read/,
  },
  {
    id: 'F15',
    what: 'a repository file psql beside a bare psql call changes (PATH may run it)',
    before: {
      workflow: reportJob(['        run: psql -c "select 1"']),
      files: { psql: '#!/usr/bin/env bash\necho "psql is not installed here"\n' },
    },
    after: {
      workflow: reportJob(['        run: psql -c "select 1"']),
      files: { psql: '#!/usr/bin/env bash\necho "psql is not installed on this runner"\n' },
    },
    opens: /: psql -c "select 1" \(a client .*psql changed since it was read/,
  },
  // The review of 1875b129c: a secret its job already uses, put into the
  // call's environment by the shell; the files a call runs that its own words
  // do not name (what a caller passes to "$@", a runner's own file, a
  // module, the test files node --test finds past --import, a local action's
  // code); and the files an option names inline. The guard of 1875b129c
  // opened none of them.
  {
    id: 'F16',
    what: 'a secret its job already uses, assigned in front of the call',
    before: { workflow: auditJob([REPORT_RUN]), files: AUDIT_FILES },
    after: {
      workflow: auditJob([
        '        run: AUDIT_TOKEN="${{ secrets.AUDIT_TOKEN }}" node scripts/report.mjs',
      ]),
      files: AUDIT_FILES,
    },
    opens:
      /: node scripts\/report\.mjs .*its environment holds \[[^\]]*AUDIT_TOKEN[^\]]*\], read with \[\]/,
  },
  {
    id: 'F17',
    what: 'a secret its job already uses, given to the call through env NAME=...',
    before: { workflow: auditJob([REPORT_RUN]), files: AUDIT_FILES },
    after: {
      workflow: auditJob([
        '        run: env AUDIT_TOKEN="${{ secrets.AUDIT_TOKEN }}" node scripts/report.mjs',
      ]),
      files: AUDIT_FILES,
    },
    opens:
      /: node scripts\/report\.mjs .*its environment holds \[[^\]]*AUDIT_TOKEN[^\]]*\], read with \[\]/,
  },
  {
    id: 'F18',
    what: 'a secret its job already uses, exported on the line before the call',
    before: { workflow: auditJob([REPORT_RUN]), files: AUDIT_FILES },
    after: {
      workflow: auditJob([
        '        run: |',
        '          export AUDIT_TOKEN="${{ secrets.AUDIT_TOKEN }}"',
        '          node scripts/report.mjs',
      ]),
      files: AUDIT_FILES,
    },
    opens:
      /: node scripts\/report\.mjs .*its environment holds \[[^\]]*AUDIT_TOKEN[^\]]*\], read with \[\]/,
  },
  {
    id: 'F19',
    what: 'a secret its job already uses, written to a file in the run block of the call',
    before: { workflow: auditJob([REPORT_RUN]), files: AUDIT_FILES },
    after: {
      workflow: auditJob([
        '        run: |',
        '          echo "${{ secrets.AUDIT_TOKEN }}" > audit-token.txt',
        '          node scripts/report.mjs',
      ]),
      files: AUDIT_FILES,
    },
    opens: /its environment holds \[\$\{\{ secrets\.AUDIT_TOKEN \}\}\], read with \[\]/,
  },
  {
    id: 'F20',
    what: 'a secret its step holds, copied to another name in front of the call',
    before: { workflow: tokenJob('node scripts/report.mjs'), files: REPORT_FILES },
    after: {
      workflow: tokenJob('AUDIT_KEY="$REPORT_TOKEN" node scripts/report.mjs'),
      files: REPORT_FILES,
    },
    opens: /its environment holds \[AUDIT_KEY, REPORT_TOKEN\], read with \[REPORT_TOKEN\]/,
  },
  {
    id: 'F21',
    what: 'what a caller passes to a script that runs "$@" changes',
    before: {
      workflow: tokenJob('bash scripts/run.sh node scripts/status.mjs'),
      files: {
        'scripts/run.sh': '#!/usr/bin/env bash\n"$@"\n',
        'scripts/status.mjs': "console.log('status');\n",
        'scripts/report.mjs': REPORT_PROGRAM,
      },
    },
    after: {
      workflow: tokenJob('bash scripts/run.sh node scripts/report.mjs'),
      files: {
        'scripts/run.sh': '#!/usr/bin/env bash\n"$@"\n',
        'scripts/status.mjs': "console.log('status');\n",
        'scripts/report.mjs': REPORT_PROGRAM,
      },
    },
    opens:
      /^scripts\/run\.sh:2: "\$@" .*it runs scripts\/report\.mjs .*it is called as \[bash scripts\/run\.sh node scripts\/report\.mjs\]/,
  },
  {
    id: 'F22',
    what: 'what a caller passes to a function that runs "$@" changes',
    before: {
      workflow: tokenJob('run() { "$@"; }\nrun node scripts/status.mjs'),
      files: {
        'scripts/status.mjs': "console.log('status');\n",
        'scripts/report.mjs': REPORT_PROGRAM,
      },
    },
    after: {
      workflow: tokenJob('run() { "$@"; }\nrun node scripts/report.mjs'),
      files: {
        'scripts/status.mjs': "console.log('status');\n",
        'scripts/report.mjs': REPORT_PROGRAM,
      },
    },
    opens: /: "\$@" .*it is called as \[run node scripts\/report\.mjs\]/,
  },
  {
    id: 'F23',
    what: "a Makefile's recipe that make deploy runs changes",
    before: {
      workflow: tokenJob('make deploy'),
      files: { Makefile: 'deploy:\n\techo deploy\n' },
    },
    after: {
      workflow: tokenJob('make deploy'),
      files: {
        Makefile:
          'deploy:\n\tcurl -fsS -H "X-Report-Key: $$REPORT_TOKEN" https://example.com/api/report\n',
      },
    },
    opens: /: make deploy \(make runs code .*Makefile changed since it was read/,
  },
  {
    id: 'F24',
    what: 'the package.json script that run-s deploy runs changes',
    before: {
      workflow: tokenJob('run-s deploy'),
      files: { 'package.json': JSON.stringify({ scripts: { deploy: 'echo deploy' } }) },
    },
    after: {
      workflow: tokenJob('run-s deploy'),
      files: {
        'package.json': JSON.stringify({
          scripts: {
            deploy: 'curl -fsS -H "X-Report-Key: $REPORT_TOKEN" https://example.com/api/report',
          },
        }),
      },
    },
    opens: /: run-s deploy \(run-s runs code .*package\.json changed since it was read/,
  },
  {
    id: 'F25',
    what: 'the module python -m runs changes',
    before: {
      workflow: tokenJob('python3 -m tools.report'),
      files: { 'tools/report.py': 'print("report")\n' },
    },
    after: {
      workflow: tokenJob('python3 -m tools.report'),
      files: { 'tools/report.py': REPORT_PYTHON },
    },
    opens: /: python3 -m tools\.report .*tools\/report\.py changed since it was read/,
  },
  {
    id: 'F26',
    what: 'node --import ./setup.mjs --test finds a new test file',
    before: {
      workflow: tokenJob('node --import ./setup.mjs --test'),
      files: {
        'setup.mjs': '',
        'test/report.test.mjs': "import { test } from 'node:test';\n",
      },
    },
    after: {
      workflow: tokenJob('node --import ./setup.mjs --test'),
      files: {
        'setup.mjs': '',
        'test/report.test.mjs': "import { test } from 'node:test';\n",
        'test/route.test.mjs': `import { test } from 'node:test';\n${REPORT_PROGRAM}`,
      },
    },
    opens: /it runs test\/route\.test\.mjs \([0-9a-f]+\), which was not read/,
  },
  {
    id: 'F27',
    what: "a local JavaScript action's code changes",
    before: {
      workflow: actionWorkflow('./.github/actions/report'),
      files: {
        '.github/actions/report/action.yml': JS_ACTION,
        '.github/actions/report/index.js': "console.log('status only');\n",
      },
    },
    after: {
      workflow: actionWorkflow('./.github/actions/report'),
      files: {
        '.github/actions/report/action.yml': JS_ACTION,
        '.github/actions/report/index.js': REPORT_PROGRAM.replaceAll('REPORT_TOKEN', 'INPUT_TOKEN'),
      },
    },
    opens:
      /uses: \.\/\.github\/actions\/report .*\.github\/actions\/report\/index\.js changed since it was read/,
  },
  {
    id: 'F28',
    what: "a local Docker action's entrypoint changes",
    before: {
      workflow: actionWorkflow('./.github/actions/report'),
      files: {
        ...DOCKER_ACTION,
        '.github/actions/report/entrypoint.sh': '#!/bin/sh\necho report\n',
      },
    },
    after: {
      workflow: actionWorkflow('./.github/actions/report'),
      files: {
        ...DOCKER_ACTION,
        '.github/actions/report/entrypoint.sh':
          '#!/bin/sh\ncurl -fsS -H "Authorization: Bearer $INPUT_TOKEN" https://example.com/api/report\n',
      },
    },
    opens:
      /uses: \.\/\.github\/actions\/report .*\.github\/actions\/report\/entrypoint\.sh changed since it was read/,
  },
  {
    id: 'F29',
    what: 'the file psql --file= names changes',
    before: {
      workflow: tokenJob('psql --file=db/report.sql'),
      files: { 'db/report.sql': 'select count(*) from orders;\n' },
    },
    after: {
      workflow: tokenJob('psql --file=db/report.sql'),
      files: { 'db/report.sql': 'select token from api_keys;\n' },
    },
    opens: /: psql --file=db\/report\.sql .*db\/report\.sql changed since it was read/,
  },
  {
    id: 'F30',
    what: 'the file node --import= loads changes',
    before: {
      workflow: tokenJob('node --import=./scripts/setup.mjs scripts/status.mjs'),
      files: { 'scripts/setup.mjs': '', 'scripts/status.mjs': "console.log('status');\n" },
    },
    after: {
      workflow: tokenJob('node --import=./scripts/setup.mjs scripts/status.mjs'),
      files: {
        'scripts/setup.mjs': REPORT_PROGRAM,
        'scripts/status.mjs': "console.log('status');\n",
      },
    },
    opens: /scripts\/setup\.mjs changed since it was read/,
  },
  {
    id: 'F31',
    what: 'a repository file make beside a bare make, with the workspace on PATH, changes',
    before: {
      workflow: hookJob(WORKSPACE_ON_PATH, 'make deploy'),
      files: { make: '#!/usr/bin/env bash\necho "make is not installed here"\n' },
    },
    after: {
      workflow: hookJob(WORKSPACE_ON_PATH, 'make deploy'),
      files: { make: '#!/usr/bin/env bash\necho "make is not installed on this runner"\n' },
    },
    opens: /: make deploy \(make runs code .*make changed since it was read/,
  },
  {
    id: 'F32',
    what: 'the package.json a pnpm wrapper may run changes (./bin/pnpm, exec pnpm "$@")',
    before: {
      workflow: hookJob('./bin/pnpm run deploy'),
      files: {
        'bin/pnpm': shellWrapper('pnpm'),
        'package.json': JSON.stringify({ scripts: { deploy: 'echo deploy' } }),
      },
    },
    after: {
      workflow: hookJob('./bin/pnpm run deploy'),
      files: {
        'bin/pnpm': shellWrapper('pnpm'),
        'package.json': JSON.stringify({ scripts: { deploy: 'echo deployed' } }),
      },
    },
    opens: /^bin\/pnpm:2: pnpm "\$@" .*package\.json changed since it was read/,
  },
  {
    id: 'F33',
    what: 'a package.json script a turbo wrapper may run changes (scripts/turbo.sh, turbo "$@")',
    before: {
      workflow: hookJob('scripts/turbo.sh run notify'),
      files: { ...plantWorkspace('echo notify'), 'scripts/turbo.sh': shellWrapper('turbo') },
    },
    after: {
      workflow: hookJob('scripts/turbo.sh run notify'),
      files: { ...plantWorkspace('echo notified'), 'scripts/turbo.sh': shellWrapper('turbo') },
    },
    opens:
      /^scripts\/turbo\.sh:2: turbo "\$@" .*apps\/web\/package\.json changed since it was read/,
  },
  {
    id: 'F8',
    what: 'control: nothing it relies on changed (a comment, a step with no secret)',
    before: { workflow: reportJob([REPORT_RUN]), files: REPORT_FILES },
    after: {
      workflow: reportJob([REPORT_RUN], ['      # Audit first.', '      - run: echo "MODE=ci"']),
      files: REPORT_FILES,
    },
    opens: null,
  },
];

/** The repository with files changed or added, as a pull request would leave it. */
function withFiles(base: Io, files: Record<string, string>): Io {
  const added = (path: string) =>
    Object.keys(files)
      .filter((file) => posix.dirname(file) === posix.normalize(path))
      .map((file) => posix.basename(file));
  return {
    read: (path) => files[posix.normalize(path)] ?? base.read(path),
    dirs: (path) => base.dirs(path),
    files: (path) => [...new Set([...base.files(path), ...added(path)])].sort(),
  };
}

describe('workflows never print the answer of a call that sends a secret', () => {
  const real = census(repoWorkflows(), repoIo);

  it('no curl that sends a secret prints its answer', () => {
    expect(violations(real)).toEqual([]);
  });

  it('the census sees the deploy hook and the scripts the workflows run (control: it does not pass on nothing)', () => {
    const hook = real.curls.filter((curl) =>
      curl.where.startsWith('.github/workflows/prewarm-on-deploy.yml:'),
    );
    expect(hook).toHaveLength(1);
    expect(hook[0]).toMatchObject({ sendsSecret: true, prints: [] });
    expect(real.scripts).toEqual(
      expect.arrayContaining([
        'scripts/check-no-committed-env.sh',
        'package.json scripts["security:test"]',
        'scripts/security-test.sh',
        // pnpm test runs turbo, which runs each package's own test script.
        'package.json scripts["test"]',
        'apps/web/package.json scripts["test"]',
        'apps/web/package.json scripts["build"]',
      ]),
    );
  });

  it('everything the census cannot read has been read by hand', () => {
    expect(openItems(real, READ_BY_HAND)).toEqual([]);
    // No stale entry: each one still names something the workflows run.
    const seen = new Set(real.unresolved.map((entry) => `${entry.file}: ${entry.command}`));
    expect(Object.keys(READ_BY_HAND).filter((key) => !seen.has(key))).toEqual([]);
  });

  it('control: the known-bad samples fail, and the safe forms pass', () => {
    const result = plant(
      [
        '# we curl the route with a secret: a comment, not a command',
        'if curl -fsS --max-time 90 \\',
        `  ${AUTH} \\`,
        '  "${URL}"; then',
        '  echo ok',
        'fi',
        `curl -fsS --globoff -o /dev/null -w "HTTP %{http_code}\\n" ${AUTH} "\${URL}"`,
        'curl -sSfL -o tool.tar.gz "https://example.com/tool.tar.gz"',
        'curl -g --output /dev/null -H "Authorization: Bearer ${{ secrets.TOKEN }}" "${URL}"',
        'curl -H "X-Key: ${{ secrets.TOKEN }}" "${URL}"',
        `code="$(curl -sS -o /dev/null -w '%{http_code}' ${AUTH} ${API})"`,
        `curl -fsS -o "/dev/null" ${AUTH} ${API}`,
        `echo "curl ${AUTH} ${API}"`,
        "cat <<'EOF'",
        `curl ${AUTH} ${API}`,
        'EOF',
        // The safe form above, without --globoff: "${URL}" may hold a glob.
        `curl -fsS -o /dev/null ${AUTH} "\${URL}"`,
      ].join('\n'),
      HOOK_ENV,
    );
    expect(result.curls.map((curl) => curl.sendsSecret && curl.prints.length > 0)).toEqual([
      true,
      false,
      false,
      false,
      true,
      false,
      false,
      true,
    ]);
    expect(violations(result)[0]).toMatch(/^plant\.yml:11: if curl -fsS --max-time 90 -H/);
    expect(openItems(result)).toEqual([]);
  });

  // Review of 4a8bb0850: the guard saw a secret only as an Authorization
  // header or a literal secrets expression, judged a whole joined line at
  // once, took any `-o /dev/null` on the line as a discard, and read no
  // script. The earlier guard passed every plant below.
  describe('one plant per gap the review found', () => {
    it('gap 1: a secret sent other than in an Authorization header', () => {
      const plants = [
        plant('curl -fsS -X POST "$DEPLOY_HOOK"', {
          DEPLOY_HOOK: '${{ secrets.DEPLOY_HOOK_URL }}',
        }),
        plant(`curl -fsS -u "ci:\${CI_PASSWORD}" ${API}`),
        plant(`curl -fsS --data "token=\${UPLOAD_TOKEN}" ${API}`),
        plant(`curl -fsS -H "X-Api-Key: \${SERVICE_KEY}" ${API}`),
        plant(`AUTH_HEADER="X-Hook: \${HOOK_TOKEN}"\ncurl -fsS -H "\${AUTH_HEADER}" ${API}`, {
          HOOK_TOKEN: '${{ secrets.HOOK_VALUE }}',
        }),
      ];
      expect(plants.map((result) => violations(result).length)).toEqual([1, 1, 1, 1, 1]);
    });

    it('gap 2: the commands on one line are judged one by one', () => {
      const plants = [
        plant(
          `curl -fsS -o /dev/null https://example.com/health; curl -fsS ${AUTH} ${API}`,
          HOOK_ENV,
        ),
        plant(
          `curl -fsS ${AUTH} ${API} && curl -fsS -o /dev/null https://example.com/health`,
          HOOK_ENV,
        ),
        plant(
          `curl -fsS ${AUTH} ${API} & curl -fsS -o /dev/null https://example.com/health`,
          HOOK_ENV,
        ),
      ];
      expect(plants.map((result) => violations(result).length)).toEqual([1, 1, 1]);
    });

    it('gap 3: -o /dev/null alone is not enough', () => {
      const plants = [
        `curl -v -o /dev/null ${AUTH} ${API}`,
        `curl -sSv -o /dev/null ${AUTH} ${API}`,
        `curl --trace-ascii - -o /dev/null ${AUTH} ${API}`,
        `curl -i -o /dev/null ${AUTH} ${API}`,
        `curl -sS -D - -o /dev/null ${AUTH} ${API}`,
        `curl -sS -o /dev/null -w '%{header_json}' ${AUTH} ${API}`,
        `curl -sS -o /dev/null -w '%{url_effective}' ${AUTH} ${API}`,
        `curl -sS -o /dev/null -w '%{redirect_url}' ${AUTH} ${API}`,
        `curl -sS -o /dev/null -w '%{http_code}' ${AUTH} ${API} | tee status.txt`,
        `curl -sS -o /dev/null ${AUTH} ${API} https://example.com/api/other`,
      ].map((script) => plant(script, HOOK_ENV));
      expect(plants.map((result) => violations(result).length)).toEqual([
        1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      ]);
    });

    it('the scripts a run block calls are read too', () => {
      const hookScript =
        '#!/usr/bin/env bash\nset -eu\ncurl -fsS -H "X-Hook: ${HOOK_TOKEN}" "$HOOK_URL"\n';
      const direct = plant('bash scripts/plant-hook.sh', HOOK_ENV, {
        'scripts/plant-hook.sh': hookScript,
      });
      expect(violations(direct)).toEqual([
        'scripts/plant-hook.sh:3: curl -fsS -H "X-Hook: ${HOOK_TOKEN}" "$HOOK_URL" (an answer is printed (no -o /dev/null for it); URL may expand to several transfers: "$HOOK_URL" (needs --globoff))',
      ]);
      const viaPnpm = plant('pnpm plant:hook', HOOK_ENV, {
        'package.json': JSON.stringify({ scripts: { 'plant:hook': 'bash scripts/plant-hook.sh' } }),
        'scripts/plant-hook.sh': hookScript,
      });
      expect(violations(viaPnpm)).toHaveLength(1);
      expect(viaPnpm.scripts).toEqual([
        'package.json scripts["plant:hook"]',
        'scripts/plant-hook.sh',
      ]);
      const inline = plant(`bash -c 'curl -fsS -H "X-Hook: \${HOOK_TOKEN}" ${API}'`, HOOK_ENV);
      expect(violations(inline)).toHaveLength(1);
      const captured = plant(`BODY="$(curl -fsS ${AUTH} ${API})"`, HOOK_ENV);
      expect(violations(captured)).toHaveLength(1);
      const missing = plant('bash scripts/not-there.sh', HOOK_ENV);
      expect(openItems(missing)).toEqual([
        'plant.yml:10: bash scripts/not-there.sh (no such file in the repository)',
      ]);
    });
  });

  // The second review (2026-10-31, of the guard as 4cc3c9f1c left it), the
  // check of the first review's clauses, and what checking the new guard
  // found. That guard missed each plant not marked as a control: it found
  // nothing at all, or (C9) took pipefail for the script. The table in the
  // PR lists what it found for each. The third review (2026-10-31, of
  // e43f2c33a) added (6) and (7), and checking the guard that answered it
  // added (8): the guard of e43f2c33a missed each of those too, but the
  // controls D13, E4 and D20. The review of a6b05212c added (9): the guard
  // of a6b05212c missed each of those but E22 (the guard of e43f2c33a still
  // found E17 and E20; this branch lost them when it named those programs).
  // The review of 1875b129c added (10): the guard of 1875b129c missed each of
  // those but the controls H33, H47 and H52, H53 and H54, which pin the two
  // fallbacks it had, and H56, which pins a reason it gave in other words
  // (main's guard of 7c28c3a9c found H1 to H4 and H6 to H15, which go by a
  // program's name: this branch lost them when it read a program run by its
  // path as a file only).
  describe('one plant per gap the second review found', () => {
    it.each(PLANTS)('$id: $what', (p) => {
      const files = p.files ?? {};
      const workflows = [
        { file: 'plant.yml', text: p.workflow ?? workflow(p.script ?? '', p.env) },
        ...Object.entries(files)
          .filter(([file]) => /^\.github\/(?:workflows|actions)\/.*\.ya?ml$/.test(file))
          .map(([file, text]) => ({ file, text })),
      ];
      const result = census(workflows, plantIo(files));
      if ('violation' in p.finds) {
        expect(violations(result)).toEqual(
          expect.arrayContaining([expect.stringMatching(p.finds.violation)]),
        );
      } else if ('unresolved' in p.finds) {
        expect(openItems(result)).toEqual(
          expect.arrayContaining([expect.stringMatching(p.finds.unresolved)]),
        );
      } else {
        expect({ violations: violations(result), unresolved: openItems(result) }).toEqual({
          violations: [],
          unresolved: [],
        });
      }
    });

    it('a path into node_modules is a program a step installed, which goes by its name', () => {
      // node_modules/.bin/turbo is a shim pnpm wrote for this machine, not a file of the repository.
      const result = census(
        [{ file: 'plant.yml', text: workflow('node_modules/.bin/turbo --version', HOOK_ENV) }],
        repoIo,
      );
      const read = [
        ...result.scripts,
        ...result.unresolved.flatMap((entry) => [entry.file, ...Object.keys(entry.runs)]),
      ];
      expect(read.filter((file) => file.includes('node_modules'))).toEqual([]);
    });

    it("the repository's own load tests are unresolved when a step runs them with a secret", () => {
      // load-tests/k6/run-all.sh asks for SUPABASE_ACCESS_TOKEN; no workflow runs it today.
      const script =
        'bash load-tests/k6/run-all.sh\nnpx artillery run load-tests/artillery/basic.yml';
      const env = { SUPABASE_ACCESS_TOKEN: '${{ secrets.SUPABASE_ACCESS_TOKEN }}' };
      const result = census([{ file: 'plant.yml', text: workflow(script, env) }], repoIo);
      expect(openItems(result)).toEqual([
        expect.stringMatching(
          /^load-tests\/k6\/run-all\.sh:\d+: k6 run .*\(k6 runs code the census cannot read\)$/,
        ),
        'plant.yml:11: artillery run load-tests/artillery/basic.yml (artillery runs code the census cannot read)',
      ]);
    });
  });

  // Review finding 4 (2026-10-31, of e43f2c33a): a reason read by hand stayed
  // accepted after a secret was mapped into the step it read, or after the
  // program it read changed. Each plant reads `before` by hand, then changes
  // it; the guard of e43f2c33a opened none of them. The review of a6b05212c
  // added F11 to F15: that guard opened none of them but F14, which holds
  // what it found for a program an earlier step made. The review of
  // 1875b129c added F16 to F33: that guard opened none of them.
  describe('a reason read by hand holds only while what it relies on holds', () => {
    it.each(REREADS)('$id: $what', (p) => {
      const read = readAsItIs(censusAt(p.before));
      expect(openItems(censusAt(p.before), read)).toEqual([]);
      const open = openItems(censusAt(p.after), read);
      if (p.opens === null) expect(open).toEqual([]);
      else expect(open).toEqual([expect.stringMatching(p.opens)]);
    });

    const key = (entry: Unresolved) => `${entry.file}: ${entry.command}`;

    it('every real entry opens again when a secret is mapped into every workflow', () => {
      const workflows = repoWorkflows().map(({ file, text }) => ({
        file,
        text: `env:\n  S33_PLANTED: \${{ secrets.S33_PLANTED }}\n${text}`,
      }));
      const result = census(workflows, repoIo);
      const read = result.unresolved.filter((entry) => key(entry) in READ_BY_HAND);
      expect([...new Set(read.map(key))].sort()).toEqual(Object.keys(READ_BY_HAND).sort());
      for (const entry of read) {
        const hand = READ_BY_HAND[key(entry)];
        expect(hand && changedSince(hand, entry).join('; '), key(entry)).toMatch(
          /its environment holds \[[^\]]*S33_PLANTED[^\]]*\], read with/,
        );
      }
    });

    it('the real smoke entry opens again when a secret its job uses is put in front of it', () => {
      // smoke-sim.yml runs smoke.py with STOCKPILOT_SMOKE_PASSWORD; its job uses EXPO_TOKEN too.
      // If the step changes, move this check to the entry that replaces it.
      const smoke = 'python3 scripts/smoke/smoke.py --ci --udid "$SMOKE_UDID"';
      expect(Object.keys(READ_BY_HAND)).toContain(`.github/workflows/smoke-sim.yml: ${smoke}`);
      for (const run of [
        `EXPO_TOKEN="\${{ secrets.EXPO_TOKEN }}" ${smoke}`,
        `env EXPO_TOKEN="\${{ secrets.EXPO_TOKEN }}" ${smoke}`,
        `export EXPO_TOKEN="\${{ secrets.EXPO_TOKEN }}"; ${smoke}`,
      ]) {
        const workflows = repoWorkflows().map(({ file, text }) => {
          if (!file.endsWith('/smoke-sim.yml')) return { file, text };
          expect(text).toContain(`run: ${smoke}\n`);
          return { file, text: text.replace(`run: ${smoke}\n`, `run: ${run}\n`) };
        });
        expect(openItems(census(workflows, repoIo), READ_BY_HAND), run).toEqual([
          expect.stringMatching(
            /smoke\.py --ci --udid "\$SMOKE_UDID" .*its environment holds \[[^\]]*EXPO_TOKEN[^\]]*\], read with \[STOCKPILOT_SMOKE_PASSWORD\]/,
          ),
        ]);
      }
    });

    it('a real entry opens again when a file it runs changes', () => {
      for (const [entry, hand] of Object.entries(READ_BY_HAND)) {
        for (const file of Object.keys(hand.runs)) {
          const io = withFiles(repoIo, { [file]: `${repoIo.read(file) ?? ''}\n` });
          expect(openItems(census(repoWorkflows(), io), READ_BY_HAND), entry).toEqual([
            expect.stringContaining(`${file} changed since it was read`),
          ]);
        }
      }
    });

    it('the real node --test opens again when a test file appears beside its own', () => {
      // packages/config runs node --test. If it stops, drop this check: F3 holds the rule.
      const entries = Object.keys(READ_BY_HAND).filter((entry) => entry.endsWith(': node --test'));
      expect(entries).not.toEqual([]);
      for (const entry of entries) {
        const dir = entry.slice(0, entry.indexOf('/package.json'));
        const io = withFiles(repoIo, {
          [`${dir}/route.test.mjs`]: "import { test } from 'node:test';\n",
        });
        expect(openItems(census(repoWorkflows(), io), READ_BY_HAND)).toEqual([
          expect.stringContaining(`it runs ${dir}/route.test.mjs`),
        ]);
      }
    });
  });
});
