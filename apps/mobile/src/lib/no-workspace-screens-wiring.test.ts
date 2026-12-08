import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * CALL-SITE PINS for "You're not in a workspace right now" (the phone
 * follow-up, 2026-12; walk N Unexpected 4: a member in no workspace saw
 * "Your workspace · All synced" over "Couldn't load these figures", and
 * Items read "Could not load your workspace. Check your connection..." over
 * "Items did not load."). When the line is said is set-up-inputs.ts
 * accountInNoWorkspace, tested in set-up-inputs.no-workspace.test.ts; the
 * screens import native modules and cannot render under vitest, so these keep
 * them wired to it, each naming the mutation it catches.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
/** Source with comments stripped and whitespace collapsed. */
const code = (file: string) =>
  readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

const home = code('app/(drawer)/(tabs)/index.tsx');
const inventory = code('app/(drawer)/(tabs)/inventory.tsx');
const books = code('app/(drawer)/(tabs)/books.tsx');
const hook = code('src/lib/use-not-in-workspace.ts');

describe('the hook follows the answers store', () => {
  // Mutation caught: a line that stays after the member is added back.
  it('reads accountInNoWorkspace for the signed-in member, and hears every change', () => {
    expect(hook).toContain('const userId = user?.id ?? null;');
    expect(hook).toContain(
      'return React.useSyncExternalStore(subscribeSetUpInputs, () => accountInNoWorkspace(userId));',
    );
  });
});

describe('each screen says it only with no workspace shown and none loading', () => {
  it.each([
    ['Home', home],
    ['Inventory', inventory],
    ['Books', books],
  ])('%s', (_name, src) => {
    expect(src).toContain('const accountInNoWorkspace = useNotInWorkspace();');
    expect(src).toContain('const notInWorkspace = noWorkspace && accountInNoWorkspace;');
    expect(src).toContain("import { NOT_IN_WORKSPACE_COPY } from '@/lib/proposed-copy';");
  });
});

describe('Home: one line in place of the figures, the scan card and the movements', () => {
  // Mutation caught: "Couldn't load these figures" for a member in no workspace.
  it('drawn before the spinner and the content', () => {
    expect(home).toContain(
      '{notInWorkspace ? ( <View key={`none-${scaleKey}`} style={lg ? GLASS_HOME.block : styles.figuresFailed}> <Card padding={16}> <Body size={14.5}>{NOT_IN_WORKSPACE_COPY}</Body> </Card> </View> ) : loading && !noWorkspace ? (',
    );
  });
});

describe('Home: no workspace line under the greeting for a member in no workspace', () => {
  // Mutation caught: "Your workspace · All synced" (Classic) or "Your workspace
  // · <date>" (Liquid Glass) over "You're not in a workspace right now". The
  // condition is the one line's own, so a member with a workspace still sees it.
  it('the subline is drawn only when the line is not', () => {
    expect(home).toContain(
      '{notInWorkspace ? null : lg ? ( <GlassHomeSubline key={`subline-${scaleKey}`} orgName={orgName} now={now} /> ) : ( <Mono key={`subline-${scaleKey}`}',
    );
    expect(home.match(/<GlassHomeSubline /g)).toHaveLength(1);
    expect(home.match(/key=\{`subline-\$\{scaleKey\}`\}/g)).toHaveLength(2);
  });
});

describe('Inventory and Books: the line in the list, the failure line not over it', () => {
  // Mutation caught: "Could not load your workspace. Check your connection"
  // over the list of a member who is in no workspace, or "did not load" under it.
  it('Inventory', () => {
    expect(inventory).toContain(
      '{noWorkspace ? ( notInWorkspace ? null : ( <Body size={11.5} color={c.warnText} style={{ marginTop: 8 }}> {NO_WORKSPACE_LINE} </Body> ) ) : loadError !== null ? (',
    );
    expect(inventory).toContain(
      "notInWorkspace ? ( <View key={`empty-${scaleKey}`} style={styles.empty}> <Body style={{ textAlign: 'center' }}>{NOT_IN_WORKSPACE_COPY}</Body> </View> ) : listFailed ? ( <View key={`empty-${scaleKey}`} style={styles.empty}> <Display size={18}>Items did not load.</Display>",
    );
  });

  it('Books', () => {
    expect(books).toContain(
      '{noWorkspace ? ( notInWorkspace ? null : ( <Body size={11.5} color={c.warnText} style={{ marginTop: 8 }}> {NO_WORKSPACE_LINE} </Body> ) ) : loadError !== null ? (',
    );
    expect(books).toContain(
      "notInWorkspace ? ( <View key={`empty-${scaleKey}`} style={styles.empty}> <Body style={{ textAlign: 'center' }}>{NOT_IN_WORKSPACE_COPY}</Body> </View> ) : listFailed ? ( <View key={`empty-${scaleKey}`} style={styles.empty}> <Display size={18}>Books did not load.</Display>",
    );
  });

  // A pull with no workspace still asks for it again (the list read itself):
  // a member added back gets the workspace from the pull.
  it('a pull with no workspace asks for it again, as before', () => {
    expect(inventory).toContain('await retryWorkspace();');
    expect(books).toContain('await retryWorkspace();');
  });
});
