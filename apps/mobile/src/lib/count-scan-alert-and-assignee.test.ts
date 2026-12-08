import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { screenFunction } from './__fixtures__/screen-functions';

/**
 * THE COUNT SCANNER READS NOTHING BEHIND AN ALERT, AND SAYS WHEN A COUNT IS
 * ASSIGNED TO SOMEONE ELSE (B130).
 *
 * Behind "No cached lines" or "Not in this count" the camera kept reading, and
 * each code raised another alert on top. And a member could open the scanner
 * on a count assigned to another employee and type counts the server then
 * refused. The scanner now reads nothing while one of its alerts is up, and
 * says up front, once, that the count is assigned to another employee. The
 * refusal is a convenience on this screen; the server decides every save.
 *
 * The screen's own functions are RUN (screen-functions.ts).
 */

const SCAN = 'app/cycle-count/scan/[id].tsx';
const COUNT_ID = '0a000000-0000-0000-0000-0000000000b3';
const ME = '0b000000-0000-0000-0000-000000000001';
const SOMEONE_ELSE = '0b000000-0000-0000-0000-000000000002';
const ASSIGNED_ELSEWHERE = "This count is assigned to another employee. You can't enter counts on it.";

type Button = { text?: string; onPress?: () => void };
type Options = { cancelable?: boolean; onDismiss?: () => void };

function alerts() {
  const native = vi.fn();
  const changes: boolean[] = [];
  const make = screenFunction<
    (onChange: (up: boolean) => void) => {
      isUp(): boolean;
      alert(title: string, message?: string, buttons?: Button[], options?: Options): void;
    }
  >(SCAN, 'scannerAlerts', { NativeAlert: { alert: native } });
  const a = make((up) => changes.push(up));
  return { a, native, changes };
}

describe('the scanner reads nothing while one of its alerts is up', () => {
  it('is up from the moment an alert is raised, and the alert is the same as before', () => {
    const { a, native, changes } = alerts();
    expect(a.isUp()).toBe(false);
    a.alert('Not in this count', 'No such code.');
    expect(a.isUp()).toBe(true);
    expect(changes).toEqual([true]);
    const [title, message, buttons] = native.mock.calls[0] as [string, string, Button[]];
    expect(title).toBe('Not in this count');
    expect(message).toBe('No such code.');
    // No buttons given: the one default button, as the phone draws it.
    expect(buttons.map((b) => b.text)).toEqual(['OK']);
  });

  it('reads again once the alert is answered, and the alert own answer still runs once', () => {
    const { a, native, changes } = alerts();
    const leave = vi.fn();
    a.alert('No cached lines', 'Open it once while online.', [{ text: 'OK', onPress: leave }], {
      cancelable: true,
      onDismiss: leave,
    });
    expect(a.isUp()).toBe(true);
    const [, , buttons] = native.mock.calls[0] as [string, string, Button[]];
    buttons[0]!.onPress!();
    expect(a.isUp()).toBe(false);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([true, false]);
  });

  it('reads again when the alert is dismissed (Android), and the dismissal still runs', () => {
    const { a, native } = alerts();
    const dismissed = vi.fn();
    a.alert('Count not saved', 'Try again.', [{ text: 'OK' }], {
      cancelable: true,
      onDismiss: dismissed,
    });
    const [, , , options] = native.mock.calls[0] as [string, string, Button[], Options];
    expect(options.cancelable).toBe(true);
    options.onDismiss!();
    expect(a.isUp()).toBe(false);
    expect(dismissed).toHaveBeenCalledTimes(1);
  });

  it('the camera is given no reader while an alert is up, and a code that arrives first is dropped', () => {
    const src = readFileSync(path.resolve(__dirname, '../..', SCAN), 'utf8');
    expect(src).toContain('onBarcodeScanned={alertUp ? undefined : onScan}');
    const onBarcode = vi.fn();
    const up = { value: true };
    const onScan = screenFunction<(s: { data: string }) => unknown>(SCAN, 'onScan', {
      Alert: { isUp: () => up.value },
      onBarcode,
    });
    onScan({ data: '12345' });
    expect(onBarcode).not.toHaveBeenCalled();
    up.value = false;
    onScan({ data: '12345' });
    expect(onBarcode).toHaveBeenCalledWith({ data: '12345' });
  });

  it('every alert of the scanner goes through it (none is raised on the native alert directly)', () => {
    const src = readFileSync(path.resolve(__dirname, '../..', SCAN), 'utf8');
    const native = src.match(/NativeAlert\.alert\(/g) ?? [];
    expect(native).toHaveLength(1);
    expect(src).toContain('const [Alert] = React.useState(() => scannerAlerts(setAlertUp));');
  });
});

function refusal(
  over: Partial<{
    assignee: string | null | undefined;
    access: string;
    offer: string;
    user: { id: string } | null;
    snap: unknown;
    isCurrent: () => boolean;
  }> = {},
) {
  const o = { assignee: SOMEONE_ELSE, access: 'allowed', offer: 'hidden', user: { id: ME }, ...over };
  const getCycleCount = vi.fn(async () =>
    'snap' in over ? over.snap : { header: { id: COUNT_ID, assignedTo: o.assignee }, lines: [] },
  );
  const say = vi.fn();
  const leave = vi.fn();
  const run = screenFunction<(isCurrent: () => boolean) => Promise<void>>(
    SCAN,
    'refuseAssignedCount',
    {
      id: COUNT_ID,
      user: o.user,
      access: o.access,
      assignOffer: o.offer,
      getCycleCount,
      openNotice: { say },
      leave,
    },
  );
  return { run: () => run(over.isCurrent ?? (() => true)), getCycleCount, say, leave };
}

describe('a count assigned to another employee is refused up front', () => {
  it('says the recorded sentence once, and its OK leaves', async () => {
    const h = refusal();
    await h.run();
    expect(h.getCycleCount).toHaveBeenCalledWith(COUNT_ID);
    expect(h.say).toHaveBeenCalledTimes(1);
    const [title, message, answered] = h.say.mock.calls[0] as [string, string, () => void];
    expect(title).toBe('Could not open this count');
    expect(message).toBe(ASSIGNED_ELSEWHERE);
    answered();
    expect(h.leave).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['assigned to this member', { assignee: ME }],
    ['assigned to nobody', { assignee: null }],
    ['a member who is offered Reassign (a manager)', { offer: 'offered' }],
    ['the offer not known yet', { offer: 'pending' }],
  ] as const)('%s: opens as before, nothing said', async (_l, over) => {
    const h = refusal(over);
    await h.run();
    expect(h.say).not.toHaveBeenCalled();
  });

  it.each([
    ['no signed-in account', { user: null }],
    ['access not known or not allowed', { access: 'denied' }],
    ['access not synced yet (nothing saved is read for it)', { access: 'not-synced' }],
  ] as const)('%s: nothing is read and nothing is said', async (_l, over) => {
    const h = refusal(over);
    await h.run();
    expect(h.getCycleCount).not.toHaveBeenCalled();
    expect(h.say).not.toHaveBeenCalled();
  });

  it('no saved copy of the count: nothing said (the scanner says it has no cached lines)', async () => {
    const h = refusal({ snap: null });
    await h.run();
    expect(h.say).not.toHaveBeenCalled();
  });

  it('an answer that lands after the count, account or access changed says nothing', async () => {
    const h = refusal({ isCurrent: () => false });
    await h.run();
    expect(h.say).not.toHaveBeenCalled();
  });

  it('asks again when the count, account, access or offer changes', () => {
    const src = readFileSync(path.resolve(__dirname, '../..', SCAN), 'utf8');
    expect(src).toContain("const assignOffer = useCreateControlOffer('cycle_counts:assign');");
    expect(src).toMatch(/\}, \[user, id, orgId, access, assignOffer\]\);/);
  });

  it('uses the one sentence on record, and no other new words', () => {
    const src = readFileSync(path.resolve(__dirname, '../..', SCAN), 'utf8');
    expect(src.split(ASSIGNED_ELSEWHERE)).toHaveLength(2);
  });
});
