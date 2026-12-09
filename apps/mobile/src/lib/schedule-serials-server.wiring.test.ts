import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { effectCallback, screenCallback, screenFunction } from './__fixtures__/screen-functions';
import { scheduleCreateAlert } from './schedule-create';

// The module is loaded for what its alert says; nothing here sends a request.
vi.mock('./api', () => ({ api: vi.fn() }));

/**
 * SCHEDULE EVENTS AND SERIAL NUMBERS ARE SAVED BY THE SERVER.
 *
 * The phone's New event screen and the item screen's serial numbers send
 * their changes to the routes the website shares (schedule-create.ts,
 * serials-api.ts); the server checks who may make the change, makes it and
 * records it. The phone still reads both tables. This file holds the phone to
 * that: a scan of every source file for the two tables, and the two screens'
 * own handlers, run.
 */

const MOBILE = path.resolve(__dirname, '../..');
const code = (file: string) =>
  readFileSync(path.join(MOBILE, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const NEW_EVENT = 'app/schedule/new.tsx';
const ITEM = 'app/item/[id].tsx';

describe('the phone only reads schedule events and serial numbers', () => {
  /** Every phone source file (not a test or a fixture), from apps/mobile. */
  function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(path.join(MOBILE, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(path.join(MOBILE, rel)).isDirectory()) {
        if (name !== '__fixtures__' && name !== 'node_modules') sources(rel, out);
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        out.push(rel);
      }
    }
    return out;
  }

  /** A table's name as a string, in any of the three quotings. */
  const QUOTED = /(['"`])(schedule_events|serial_registry)\1/g;
  const STATEMENT =
    /(?:\.from\(\s*|idReadSelect\(\s*[\w.]+,\s*)(['"`])(schedule_events|serial_registry)\1[^;]*;/g;

  /** How often `src` names one of the tables, and each statement that does. */
  function scan(file: string, src: string) {
    const named = [...src.matchAll(QUOTED)].length;
    const found = [...src.matchAll(STATEMENT)].map((m) => ({
      file,
      table: m[2]!,
      statement: m[0].replace(/\s+/g, ' '),
    }));
    return { file, named, found };
  }
  const isWrite = (statement: string) => /\.(update|insert|upsert|delete)\(/.test(statement);

  /**
   * A table named outside a statement the scan reads, by file. The one entry
   * looks for the table's name in a database error's text; it is not a query.
   */
  const NAMED_OUTSIDE_A_QUERY: Readonly<Record<string, number>> = {
    'src/lib/receipt-post-error.ts': 1,
  };

  const files = [...sources('app'), ...sources('src')]
    .map((file) => scan(file, code(file)))
    .filter((f) => f.named > 0);
  const sites = files.flatMap((f) => f.found);

  it('every naming of the two tables is a read, and only in these files', () => {
    // A table named any other way (a const, a helper) would not be read by
    // this scan, so every naming must be one of the statements it found.
    for (const f of files) {
      expect(f.named - f.found.length, f.file).toBe(NAMED_OUTSIDE_A_QUERY[f.file] ?? 0);
    }
    expect(sites.map((s) => `${s.file} ${s.table}`).sort()).toEqual([
      'app/(drawer)/schedule.tsx schedule_events',
      'app/item/[id].tsx serial_registry',
      'app/item/[id].tsx serial_registry',
      // B162: the kit page's open events (read only; the hand-out is sent through the route).
      'src/lib/bundle-hand-out-events.ts schedule_events',
      'src/lib/serials-api.ts serial_registry',
      'src/lib/serials-api.ts serial_registry',
    ]);
    for (const s of sites) {
      expect(isWrite(s.statement), `${s.file}: ${s.statement.slice(0, 80)}`).toBe(false);
      expect(/\.select\(|idReadSelect\(/.test(s.statement), s.file).toBe(true);
    }
  });

  it.each([
    ['single quotes', "'schedule_events'"],
    ['double quotes', '"serial_registry"'],
    ['a template literal', '`schedule_events`'],
    ['a template literal', '`serial_registry`'],
  ])('the scan reads a table named in %s, and a save of it as a save', (_label, name) => {
    const read = scan('a.ts', `const r = await supabase.from(${name}).select('id');`);
    expect(read.named).toBe(1);
    expect(read.found).toHaveLength(1);
    expect(isWrite(read.found[0]!.statement)).toBe(false);
    for (const verb of ['update', 'insert', 'upsert', 'delete']) {
      const save = scan('a.ts', `await supabase\n  .from(${name})\n  .${verb}({ title })\n  .eq('id', id);`);
      expect(save.named, verb).toBe(1);
      expect(save.found, verb).toHaveLength(1);
      expect(isWrite(save.found[0]!.statement), verb).toBe(true);
    }
    // Named but not in a statement the scan reads: the counts differ.
    const other = scan('a.ts', `const T = ${name};\nawait supabase.from(T).insert({ title });`);
    expect(other.named).toBe(1);
    expect(other.found).toHaveLength(0);
  });

  it('the two screens send their changes through the two modules', () => {
    const newEvent = code(NEW_EVENT).replace(/\s+/g, ' ');
    expect(newEvent).toContain('outcome = await createScheduleEvent(');
    const item = code(ITEM).replace(/\s+/g, ' ');
    expect(item).toContain('const outcome = await addItemSerials(');
    expect(item).toContain('const outcome = await changeSerialStatus(');
    expect(item).toContain('const outcome = await deleteSerial(');
    const schedule = code('src/lib/schedule-create.ts').replace(/\s+/g, ' ');
    expect(schedule).toContain("export const SCHEDULE_CREATE_PATH = '/api/v1/schedule';");
    const serials = code('src/lib/serials-api.ts').replace(/\s+/g, ' ');
    expect(serials).toContain('return `/api/v1/items/${encodeURIComponent(itemId)}/serials`;');
    expect(serials).toContain('return `/api/v1/serials/${encodeURIComponent(serialId)}`;');
  });
});

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'b0000000-0000-4000-8000-00000000000b';
const SHOWN = `${USER}:${ORG}`;

/** A promise the test settles by hand. */
function held<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A table write left in a handler fails the test loudly. */
const noTableWrites = {
  from: () => {
    throw new Error('the screen wrote a table');
  },
};

describe('New event', () => {
  const STARTS = new Date('2026-12-09T17:00:00.000Z');
  const ENDS = new Date('2026-12-09T18:00:00.000Z');

  function screen(over: Record<string, unknown> = {}) {
    const state = { busy: [] as boolean[] };
    const create = vi.fn();
    const alert = vi.fn();
    const back = vi.fn();
    const shownForRef = { current: SHOWN };
    const submitting = { current: false };
    const unknownFor = { current: null as string | null };
    const isOnline = async () => true;
    const submit = screenFunction<() => Promise<void>>(NEW_EVENT, 'submit', {
      orgId: ORG,
      userId: USER,
      startsAt: STARTS,
      endsAt: ENDS,
      title: 'Delivery',
      allDay: false,
      location: 'Dock 2',
      warehouseId: null,
      requesterName: '',
      shownForRef,
      submitting,
      unknownFor,
      scheduleCreateAlert,
      setBusy: (v: boolean) => state.busy.push(v),
      createScheduleEvent: create,
      isOnline,
      Alert: { alert },
      router: { back },
      SCHEDULE_CREATE_FAILED_TITLE: 'Could not schedule',
      supabase: noTableWrites,
      ...over,
    });
    return { state, create, alert, back, shownForRef, submitting, unknownFor, isOnline, submit };
  }

  it('sends the form with the instants the screen built, under the organization and account on screen', async () => {
    const s = screen();
    s.create.mockResolvedValue({ kind: 'saved', id: 'e1' });
    await s.submit();
    expect(s.create).toHaveBeenCalledTimes(1);
    expect(s.create).toHaveBeenCalledWith(
      {
        title: 'Delivery',
        startsAt: STARTS,
        endsAt: ENDS,
        allDay: false,
        location: 'Dock 2',
        warehouseId: null,
        requesterName: '',
      },
      ORG,
      USER,
      s.isOnline,
    );
    // The very instants, not copies rebuilt on the way.
    const form = s.create.mock.calls[0]![0] as { startsAt: Date; endsAt: Date };
    expect(form.startsAt).toBe(STARTS);
    expect(form.endsAt).toBe(ENDS);
    expect(s.back).toHaveBeenCalledTimes(1);
    expect(s.alert).not.toHaveBeenCalled();
    expect(s.state.busy).toEqual([true, false]);
  });

  it('the instants come from the organization-zone builders', () => {
    const src = code(NEW_EVENT).replace(/\s+/g, ' ');
    expect(src).toContain('() => eventStartAt(new Date(), daysFromNow, timeOfDay, allDay, zone),');
    expect(src).toContain('() => eventEndAt(startsAt, durationHours, allDay, zone),');
  });

  const MODULE_OFF = { kind: 'refused', message: 'Schedule is turned off for this organization.' };
  const NO_CONNECTION = {
    kind: 'refused',
    message: 'Could not reach the server. Check your connection and try again.',
  };
  const MAYBE_SAVED = 'This may not have been saved. Check the Schedule before adding it again.';
  const NOT_KNOWN = { kind: 'unconfirmed', message: MAYBE_SAVED };

  it.each([
    ['a refusal', MODULE_OFF, 'Could not schedule'],
    ['a result that is not known', NOT_KNOWN, 'Event not confirmed'],
  ])('%s is said under its own title, and the form stays', async (_label, outcome, title) => {
    const s = screen();
    s.create.mockResolvedValue(outcome);
    await s.submit();
    expect(s.alert).toHaveBeenCalledTimes(1);
    expect(s.alert).toHaveBeenCalledWith(title, outcome.message);
    expect(s.back).not.toHaveBeenCalled();
    expect(s.state.busy).toEqual([true, false]);
    expect(s.submitting.current).toBe(false);
  });

  it('a refused try after one that is not known says its own sentence, then, as a second paragraph, that the event may be saved', async () => {
    const s = screen();
    s.create.mockResolvedValueOnce(NOT_KNOWN).mockResolvedValue(NO_CONNECTION);
    await s.submit();
    await s.submit();
    // A refusal does not end it: the next one says it again.
    await s.submit();
    expect(s.alert.mock.calls).toEqual([
      ['Event not confirmed', MAYBE_SAVED],
      ['Event not confirmed', `${NO_CONNECTION.message}\n\n${MAYBE_SAVED}`],
      ['Event not confirmed', `${NO_CONNECTION.message}\n\n${MAYBE_SAVED}`],
    ]);
    expect(s.back).not.toHaveBeenCalled();
  });

  it('a second result that is not known says the sentence once', async () => {
    const s = screen();
    s.create.mockResolvedValue(NOT_KNOWN);
    await s.submit();
    await s.submit();
    expect(s.alert.mock.calls).toEqual([
      ['Event not confirmed', MAYBE_SAVED],
      ['Event not confirmed', MAYBE_SAVED],
    ]);
  });

  it('only an answered success ends it', async () => {
    const s = screen();
    s.create
      .mockResolvedValueOnce(NOT_KNOWN)
      .mockResolvedValueOnce({ kind: 'saved', id: 'e1' })
      .mockResolvedValue(MODULE_OFF);
    await s.submit();
    await s.submit();
    expect(s.back).toHaveBeenCalledTimes(1);
    await s.submit();
    expect(s.alert.mock.calls).toEqual([
      ['Event not confirmed', MAYBE_SAVED],
      ['Could not schedule', MODULE_OFF.message],
    ]);
  });

  it('a try that is not known under one organization or account says nothing under another', async () => {
    for (const now of [`${USER}:another-organization`, `another-account:${ORG}`]) {
      const s = screen();
      s.create.mockResolvedValueOnce(NOT_KNOWN).mockResolvedValue(MODULE_OFF);
      await s.submit();
      s.shownForRef.current = now;
      await s.submit();
      expect(s.alert.mock.calls[1], now).toEqual(['Could not schedule', MODULE_OFF.message]);
      // Back under the first, it is still not known.
      s.shownForRef.current = SHOWN;
      await s.submit();
      expect(s.alert.mock.calls[2], now).toEqual([
        'Event not confirmed',
        `${MODULE_OFF.message}\n\n${MAYBE_SAVED}`,
      ]);
    }
  });

  it('a result that is not known is kept even when it arrives after the organization changed', async () => {
    const s = screen();
    const out = held<unknown>();
    s.create.mockReturnValueOnce(out.promise).mockResolvedValue(MODULE_OFF);
    const running = s.submit();
    s.shownForRef.current = `${USER}:another-organization`;
    out.resolve(NOT_KNOWN);
    await running;
    expect(s.alert).not.toHaveBeenCalled();
    s.shownForRef.current = SHOWN;
    await s.submit();
    expect(s.alert.mock.calls).toEqual([
      ['Event not confirmed', `${MODULE_OFF.message}\n\n${MAYBE_SAVED}`],
    ]);
  });

  it('the screen keeps the try that is not known for as long as it is open', () => {
    const src = code(NEW_EVENT).replace(/\s+/g, ' ');
    expect(src).toContain('const unknownFor = React.useRef<string | null>(null);');
  });

  it('a second tap while the first is out sends nothing more', async () => {
    const s = screen();
    const first = held<unknown>();
    s.create.mockReturnValueOnce(first.promise);
    const one = s.submit();
    const two = s.submit();
    await two;
    expect(s.create).toHaveBeenCalledTimes(1);
    first.resolve({ kind: 'saved', id: 'e1' });
    await one;
    expect(s.back).toHaveBeenCalledTimes(1);
    expect(s.submitting.current).toBe(false);
  });

  it.each([
    ['saved', { kind: 'saved', id: 'e1' }],
    ['refused', { kind: 'refused', message: 'x' }],
  ])('an answer (%s) that arrives after the organization or account changed is dropped', async (_l, outcome) => {
    for (const now of [`${USER}:another-organization`, `another-account:${ORG}`, ':']) {
      const s = screen();
      const out = held<unknown>();
      s.create.mockReturnValueOnce(out.promise);
      const running = s.submit();
      s.shownForRef.current = now;
      out.resolve(outcome);
      await running;
      expect(s.alert, now).not.toHaveBeenCalled();
      expect(s.back, now).not.toHaveBeenCalled();
      expect(s.state.busy, now).toEqual([true, false]);
      expect(s.submitting.current, now).toBe(false);
    }
  });

  it('the button is released even when the request throws', async () => {
    const s = screen();
    s.create.mockRejectedValue(new Error('unexpected'));
    await expect(s.submit()).rejects.toThrow('unexpected');
    expect(s.state.busy).toEqual([true, false]);
    expect(s.submitting.current).toBe(false);
    expect(s.back).not.toHaveBeenCalled();
  });

  it.each([
    ['no organization', { orgId: null }],
    ['no account', { userId: null }],
    ['no start', { startsAt: null }],
  ])('with %s nothing is sent', async (_label, over) => {
    const s = screen(over);
    await s.submit();
    expect(s.create).not.toHaveBeenCalled();
    expect(s.state.busy).toEqual([]);
  });
});

interface Row {
  id: string;
  serial_number: string;
  current_status: string;
  receipt_line_id: string | null;
  created_at: string;
}

const ITEM_ID = 'e0000000-0000-4000-8000-00000000000e';
const WAREHOUSE = 'c0000000-0000-4000-8000-00000000000c';
const CARD_SHOWN = `${USER}:${ORG}:${ITEM_ID}`;
const A: Row = {
  id: 'f0000000-0000-4000-8000-0000000000a1',
  serial_number: 'SN-001',
  current_status: 'available',
  receipt_line_id: null,
  created_at: '2026-12-01T00:00:00.000Z',
};
const B: Row = { ...A, id: 'f0000000-0000-4000-8000-0000000000b2', serial_number: 'SN-002' };
const FROM_RECEIPT: Row = {
  ...A,
  id: 'f0000000-0000-4000-8000-0000000000c3',
  serial_number: 'SN-003',
  receipt_line_id: 'd0000000-0000-4000-8000-00000000000d',
};

describe('the item screen’s serial numbers', () => {
  function card(over: Record<string, unknown> = {}) {
    const state = {
      rows: [A, B, FROM_RECEIPT] as Row[],
      total: 3,
      error: undefined as string | null | undefined,
      errors: [] as (string | null)[],
      mutating: [] as (string | null)[],
      counts: [] as number[],
      loading: [] as boolean[],
    };
    const change = vi.fn();
    const remove = vi.fn();
    const fetchPage = vi.fn();
    const alert = vi.fn();
    const shownForRef = { current: CARD_SHOWN };
    const changing = { current: false };
    const changes = { current: 0 };
    // The screen keeps the latest total in a ref; here it reads the fake state.
    const totalRef = {
      get current() {
        return state.total;
      },
      set current(v: number) {
        state.total = v;
      },
    };
    const isOnline = async () => true;
    const deps: Record<string, unknown> = {
      organizationId: ORG,
      userId: USER,
      itemId: ITEM_ID,
      shownForRef,
      changing,
      changes,
      totalRef,
      supabase: noTableWrites,
      isOnline,
      changeSerialStatus: change,
      deleteSerial: remove,
      fetchPage,
      onCountChange: (n: number) => state.counts.push(n),
      setRows: (v: Row[] | ((prev: Row[]) => Row[])) => {
        state.rows = typeof v === 'function' ? v(state.rows) : v;
      },
      setTotal: (v: number | ((prev: number) => number)) => {
        state.total = typeof v === 'function' ? v(state.total) : v;
      },
      setError: (v: string | null) => {
        state.error = v;
        state.errors.push(v);
      },
      setMutatingId: (v: string | null) => state.mutating.push(v),
      setLoading: (v: boolean) => state.loading.push(v),
      isSerialStatus: (v: unknown) =>
        ['available', 'reserved', 'damaged', 'rejected', 'sold', 'rma'].includes(v as string),
      canDeleteSerial: (receiptLineId: string | null) => receiptLineId === null,
      Alert: { alert },
      ...over,
    };
    deps.removeRow = screenFunction(ITEM, 'removeRow', deps);
    deps.showNotKnown = screenFunction(ITEM, 'showNotKnown', deps);
    const readAgain = screenCallback<() => Promise<void>>(ITEM, 'readAgain', deps);
    const changeStatus = screenFunction<(row: Row, next: string) => Promise<void>>(
      ITEM,
      'changeStatus',
      deps,
    );
    const removeSerial = screenFunction<(row: Row) => Promise<void>>(ITEM, 'removeSerial', deps);
    deps.removeSerial = removeSerial;
    const confirmDelete = screenFunction<(row: Row) => void>(ITEM, 'confirmDelete', deps);
    return {
      state,
      change,
      remove,
      fetchPage,
      alert,
      shownForRef,
      changing,
      isOnline,
      changeStatus,
      removeSerial,
      confirmDelete,
      readAgain,
    };
  }
  const statusOf = (rows: Row[], id: string) => rows.find((r) => r.id === id)?.current_status;

  describe('a status change', () => {
    it('is sent for that row under the organization and account on screen, and shown once saved', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'saved', status: 'damaged' });
      await c.changeStatus(A, 'damaged');
      expect(c.change).toHaveBeenCalledTimes(1);
      const [input, deps] = c.change.mock.calls[0] as [unknown, { client: unknown; isOnline: unknown }];
      expect(input).toEqual({
        serialId: A.id,
        serialNumber: 'SN-001',
        status: 'damaged',
        orgId: ORG,
        userId: USER,
      });
      expect(deps.client).toBe(noTableWrites);
      expect(deps.isOnline).toBe(c.isOnline);
      expect(statusOf(c.state.rows, A.id)).toBe('damaged');
      expect(statusOf(c.state.rows, B.id)).toBe('available');
      expect(c.state.error).toBeNull();
      expect(c.state.mutating).toEqual([A.id, null]);
      expect(c.changing.current).toBe(false);
    });

    it('the same status sends nothing', async () => {
      const c = card();
      await c.changeStatus(A, 'available');
      expect(c.change).not.toHaveBeenCalled();
    });

    it('a refusal is said and the row keeps its status', async () => {
      const c = card();
      c.change.mockResolvedValue({
        kind: 'refused',
        message: 'You do not have access to do that in this organization.',
        gone: false,
      });
      await c.changeStatus(A, 'damaged');
      expect(c.state.error).toBe('You do not have access to do that in this organization.');
      expect(statusOf(c.state.rows, A.id)).toBe('available');
      expect(c.state.rows).toHaveLength(3);
      expect(c.fetchPage).not.toHaveBeenCalled();
    });

    it('a serial number the server says is gone leaves the list', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'refused', message: 'gone sentence', gone: true });
      await c.changeStatus(A, 'damaged');
      expect(c.state.error).toBe('gone sentence');
      expect(c.state.rows.map((r) => r.id)).toEqual([B.id, FROM_RECEIPT.id]);
      expect(c.state.total).toBe(2);
      expect(c.state.counts).toEqual([2]);
    });

    it('not saved: the row shows the status that was read', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'not-saved', message: 'connection sentence', status: 'reserved' });
      await c.changeStatus(A, 'damaged');
      expect(c.state.error).toBe('connection sentence');
      expect(statusOf(c.state.rows, A.id)).toBe('reserved');
    });

    it('not saved and the row is gone: it leaves the list', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'not-saved', message: 'gone sentence', status: null });
      await c.changeStatus(A, 'damaged');
      expect(c.state.error).toBe('gone sentence');
      expect(c.state.rows.map((r) => r.id)).toEqual([B.id, FROM_RECEIPT.id]);
    });

    it('not known, and the list reads: the rows are the ones read, and it is still said', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'unconfirmed', message: 'connection sentence' });
      c.fetchPage.mockResolvedValue({ rows: [{ ...A, current_status: 'damaged' }], count: 1 });
      await c.changeStatus(A, 'damaged');
      expect(c.fetchPage).toHaveBeenCalledWith(0);
      expect(c.state.rows).toEqual([{ ...A, current_status: 'damaged' }]);
      expect(c.state.total).toBe(1);
      expect(c.state.counts).toEqual([1]);
      expect(c.state.error).toBe('connection sentence');
      expect(c.state.mutating).toEqual([A.id, null]);
    });

    it('not known, and the list does not read: no row is shown, and it is said last', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'unconfirmed', message: 'connection sentence' });
      // The list read says its own failure first, as it does on any read.
      c.fetchPage.mockImplementation(async () => {
        c.state.errors.push('the read’s own words');
        c.state.error = 'the read’s own words';
        return null;
      });
      await c.changeStatus(A, 'damaged');
      expect(c.state.rows).toEqual([]);
      expect(c.state.error).toBe('connection sentence');
      expect(c.changing.current).toBe(false);
    });

    it('one change at a time: a second tap while the first is out sends nothing', async () => {
      const c = card();
      const out = held<unknown>();
      c.change.mockReturnValueOnce(out.promise);
      const one = c.changeStatus(A, 'damaged');
      await c.changeStatus(B, 'sold');
      await c.removeSerial(B);
      expect(c.change).toHaveBeenCalledTimes(1);
      expect(c.remove).not.toHaveBeenCalled();
      out.resolve({ kind: 'saved', status: 'damaged' });
      await one;
      expect(statusOf(c.state.rows, B.id)).toBe('available');
    });

    it('an answer that arrives after the organization, account or item changed is dropped', async () => {
      for (const outcome of [
        { kind: 'saved', status: 'damaged' },
        { kind: 'refused', message: 'x', gone: true },
        { kind: 'unconfirmed', message: 'x' },
      ]) {
        const c = card();
        const out = held<unknown>();
        c.change.mockReturnValueOnce(out.promise);
        const running = c.changeStatus(A, 'damaged');
        c.shownForRef.current = `another-account:${ORG}:${ITEM_ID}`;
        out.resolve(outcome);
        await running;
        expect(c.state.rows).toEqual([A, B, FROM_RECEIPT]);
        expect(c.state.errors).toEqual([null]);
        expect(c.fetchPage).not.toHaveBeenCalled();
        expect(c.state.mutating).toEqual([A.id, null]);
        expect(c.changing.current).toBe(false);
      }
    });

    it('the row is released even when the request throws', async () => {
      const c = card();
      c.change.mockRejectedValue(new Error('unexpected'));
      await expect(c.changeStatus(A, 'damaged')).rejects.toThrow('unexpected');
      expect(c.state.mutating).toEqual([A.id, null]);
      expect(c.changing.current).toBe(false);
    });

    it('with no account nothing is sent', async () => {
      const c = card({ userId: null });
      await c.changeStatus(A, 'damaged');
      expect(c.change).not.toHaveBeenCalled();
    });
  });

  describe('a pull on the item screen', () => {
    it('after a change that is not known and a list that did not read, reads the list again', async () => {
      const c = card();
      c.change.mockResolvedValue({ kind: 'unconfirmed', message: 'connection sentence' });
      c.fetchPage.mockResolvedValueOnce(null);
      await c.changeStatus(A, 'damaged');
      expect(c.state.rows).toEqual([]);
      expect(c.state.error).toBe('connection sentence');

      c.fetchPage.mockResolvedValueOnce({ rows: [{ ...A, current_status: 'damaged' }, B], count: 2 });
      await c.readAgain();
      // The pull's read is the quiet one: a failure of it says nothing.
      expect(c.fetchPage).toHaveBeenLastCalledWith(0, true);
      expect(c.state.rows).toEqual([{ ...A, current_status: 'damaged' }, B]);
      expect(c.state.total).toBe(2);
      expect(c.state.counts).toEqual([2]);
      // What was said was about rows that are no longer the ones shown.
      expect(c.state.error).toBeNull();
    });

    /** The card's own read, run against a list read that fails with `words`. */
    function realRead(c: ReturnType<typeof card>, words: string) {
      const answer = { data: null, count: null, error: { message: words } };
      const query: Record<string, unknown> = {};
      for (const step of ['select', 'eq', 'order']) query[step] = () => query;
      query.range = async () => answer;
      return screenCallback<(offset: number, quiet?: boolean) => Promise<unknown>>(ITEM, 'fetchPage', {
        supabase: { from: () => query },
        organizationId: ORG,
        itemId: ITEM_ID,
        SERIALS_PAGE_SIZE: 25,
        isSerialStatus: () => true,
        setError: (v: string | null) => {
          c.state.error = v;
          c.state.errors.push(v);
        },
      });
    }

    it('a list that still does not read leaves the card as it was: what it said stays, and nothing else is said', async () => {
      const c = card();
      c.state.rows = [];
      c.state.error = 'connection sentence';
      const read = realRead(c, 'the read’s own words');
      c.fetchPage.mockImplementation(read);
      await c.readAgain();
      expect(c.fetchPage).toHaveBeenCalledWith(0, true);
      expect(c.state.rows).toEqual([]);
      expect(c.state.error).toBe('connection sentence');
      expect(c.state.errors).toEqual([]);
      expect(c.state.counts).toEqual([]);
    });

    it('a loaded card whose pull does not read shows nothing new', async () => {
      const c = card();
      c.fetchPage.mockImplementation(realRead(c, 'the read’s own words'));
      await c.readAgain();
      expect(c.state.rows.map((r) => r.id)).toEqual([A.id, B.id, FROM_RECEIPT.id]);
      expect(c.state.error).toBeUndefined();
      expect(c.state.errors).toEqual([]);
    });

    it('any other read that fails still says so', async () => {
      const c = card();
      expect(await realRead(c, 'the read’s own words')(0)).toBeNull();
      expect(c.state.errors).toEqual(['the read’s own words']);
    });

    it('a read still out when a status change starts is dropped: the saved status stays', async () => {
      const c = card();
      const out = held<unknown>();
      c.fetchPage.mockReturnValueOnce(out.promise);
      const pull = c.readAgain();
      c.change.mockResolvedValue({ kind: 'saved', status: 'damaged' });
      await c.changeStatus(A, 'damaged');
      out.resolve({ rows: [A, B, FROM_RECEIPT], count: 3 });
      await pull;
      expect(statusOf(c.state.rows, A.id)).toBe('damaged');
      expect(c.state.counts).toEqual([]);
    });

    it('a read still out when a status change is refused is dropped: what was said stays', async () => {
      const c = card();
      const out = held<unknown>();
      c.fetchPage.mockReturnValueOnce(out.promise);
      const pull = c.readAgain();
      c.change.mockResolvedValue({ kind: 'refused', message: 'a sentence', gone: false });
      await c.changeStatus(A, 'damaged');
      out.resolve({ rows: [A, B, FROM_RECEIPT], count: 3 });
      await pull;
      expect(c.state.error).toBe('a sentence');
    });

    it('a read still out when a delete starts is dropped: the row stays gone', async () => {
      const c = card();
      const out = held<unknown>();
      c.fetchPage.mockReturnValueOnce(out.promise);
      const pull = c.readAgain();
      c.remove.mockResolvedValue({ kind: 'saved' });
      await c.removeSerial(A);
      out.resolve({ rows: [A, B, FROM_RECEIPT], count: 3 });
      await pull;
      expect(c.state.rows.map((r) => r.id)).toEqual([B.id, FROM_RECEIPT.id]);
      expect(c.state.total).toBe(2);
      expect(c.state.errors).toEqual([]);
    });

    it('a read that answers while a change is still out is dropped', async () => {
      const c = card();
      const out = held<unknown>();
      c.fetchPage.mockReturnValueOnce(out.promise);
      const pull = c.readAgain();
      const change = held<unknown>();
      c.change.mockReturnValueOnce(change.promise);
      const changing = c.changeStatus(A, 'damaged');
      out.resolve({ rows: [B], count: 1 });
      await pull;
      expect(c.state.rows.map((r) => r.id)).toEqual([A.id, B.id, FROM_RECEIPT.id]);
      change.resolve({ kind: 'saved', status: 'damaged' });
      await changing;
      expect(statusOf(c.state.rows, A.id)).toBe('damaged');
    });

    it('while a change is out nothing is read: its own result says what is shown', async () => {
      const c = card();
      c.changing.current = true;
      await c.readAgain();
      expect(c.fetchPage).not.toHaveBeenCalled();
    });

    it('a read that answers after the organization, account or item changed is dropped', async () => {
      const c = card();
      const out = held<unknown>();
      c.fetchPage.mockReturnValueOnce(out.promise);
      const running = c.readAgain();
      c.shownForRef.current = `${USER}:${ORG}:another-item`;
      out.resolve({ rows: [], count: 0 });
      await running;
      expect(c.state.rows.map((r) => r.id)).toEqual([A.id, B.id, FROM_RECEIPT.id]);
      expect(c.state.counts).toEqual([]);
    });

    it('each pull runs it once, and nothing runs it before the first pull', () => {
      const readAgain = vi.fn();
      const pulls = { current: 0 };
      const run = (refreshNonce: number) =>
        effectCallback<() => void>(ITEM, 'pulls.current', { pulls, refreshNonce, readAgain })();
      run(0);
      expect(readAgain).not.toHaveBeenCalled();
      run(1);
      run(1);
      expect(readAgain).toHaveBeenCalledTimes(1);
      run(2);
      expect(readAgain).toHaveBeenCalledTimes(2);
    });

    it('the screen counts its pulls and hands the count to the card', () => {
      const src = code(ITEM).replace(/\s+/g, ' ');
      expect(src).toContain('const [serialsPulls, setSerialsPulls] = React.useState(0);');
      expect(src).toContain('refreshVerification(); setSerialsPulls((n) => n + 1); await load();');
      expect(src).toContain('onCountChange={setSerialCount} refreshNonce={serialsPulls} />');
      expect(src).toContain('const pulls = React.useRef(refreshNonce);');
    });
  });

  describe('a delete', () => {
    const pressDelete = (alert: ReturnType<typeof vi.fn>) => {
      const buttons = alert.mock.calls[0]![2] as { text: string; onPress?: () => void }[];
      buttons.find((b) => b.text === 'Delete')!.onPress!();
    };

    it('a serial number from a receipt is stopped before any question, in the words it had', () => {
      const c = card();
      c.confirmDelete(FROM_RECEIPT);
      expect(c.state.error).toBe('From PO receipt — change status instead.');
      expect(c.alert).not.toHaveBeenCalled();
      expect(c.remove).not.toHaveBeenCalled();
    });

    it('asks first, then sends it for that row under the organization and account on screen', async () => {
      const c = card();
      c.remove.mockResolvedValue({ kind: 'saved' });
      c.confirmDelete(A);
      expect(c.alert).toHaveBeenCalledTimes(1);
      expect(c.alert.mock.calls[0]!.slice(0, 2)).toEqual([
        'Delete serial?',
        'SN-001 will be removed from the registry.',
      ]);
      expect(c.remove).not.toHaveBeenCalled();
      pressDelete(c.alert);
      await vi.waitFor(() => expect(c.changing.current).toBe(false));
      expect(c.remove).toHaveBeenCalledTimes(1);
      expect(c.remove.mock.calls[0]![0]).toEqual({
        serialId: A.id,
        serialNumber: 'SN-001',
        orgId: ORG,
        userId: USER,
      });
      expect(c.state.rows.map((r) => r.id)).toEqual([B.id, FROM_RECEIPT.id]);
      expect(c.state.total).toBe(2);
      expect(c.state.counts).toEqual([2]);
      expect(c.state.mutating).toEqual([A.id, null]);
    });

    it('Delete pressed after the organization or account changed sends nothing', () => {
      const c = card();
      c.confirmDelete(A);
      c.shownForRef.current = `${USER}:another-organization:${ITEM_ID}`;
      pressDelete(c.alert);
      expect(c.remove).not.toHaveBeenCalled();
      expect(c.state.mutating).toEqual([]);
    });

    it('a refusal is said and the row stays', async () => {
      const c = card();
      c.remove.mockResolvedValue({
        kind: 'refused',
        message: 'This serial was captured at a purchase order receipt. Change its status instead.',
        gone: false,
      });
      await c.removeSerial(A);
      expect(c.state.error).toBe(
        'This serial was captured at a purchase order receipt. Change its status instead.',
      );
      expect(c.state.rows).toHaveLength(3);
    });

    it('already gone: it is said and the row leaves the list', async () => {
      const c = card();
      c.remove.mockResolvedValue({ kind: 'refused', message: 'gone sentence', gone: true });
      await c.removeSerial(A);
      expect(c.state.error).toBe('gone sentence');
      expect(c.state.rows.map((r) => r.id)).toEqual([B.id, FROM_RECEIPT.id]);
    });

    it('not saved: it is said and the row stays', async () => {
      const c = card();
      c.remove.mockResolvedValue({ kind: 'not-saved', message: 'connection sentence' });
      await c.removeSerial(A);
      expect(c.state.error).toBe('connection sentence');
      expect(c.state.rows).toHaveLength(3);
    });

    it('not known, and the list does not read: no row is shown, and it is said', async () => {
      const c = card();
      c.remove.mockResolvedValue({ kind: 'unconfirmed', message: 'connection sentence' });
      c.fetchPage.mockResolvedValue(null);
      await c.removeSerial(A);
      expect(c.fetchPage).toHaveBeenCalledWith(0);
      expect(c.state.rows).toEqual([]);
      expect(c.state.error).toBe('connection sentence');
    });

    it('an answer that arrives after the account changed is dropped', async () => {
      const c = card();
      const out = held<unknown>();
      c.remove.mockReturnValueOnce(out.promise);
      const running = c.removeSerial(A);
      c.shownForRef.current = `another-account:${ORG}:${ITEM_ID}`;
      out.resolve({ kind: 'saved' });
      await running;
      expect(c.state.rows).toHaveLength(3);
      expect(c.state.mutating).toEqual([A.id, null]);
      expect(c.changing.current).toBe(false);
    });

    it('the row is released even when the request throws', async () => {
      const c = card();
      c.remove.mockRejectedValue(new Error('unexpected'));
      await expect(c.removeSerial(A)).rejects.toThrow('unexpected');
      expect(c.state.mutating).toEqual([A.id, null]);
      expect(c.changing.current).toBe(false);
    });
  });

  describe('adding', () => {
    function sheet(over: Record<string, unknown> = {}) {
      const state = { busy: [] as boolean[], errors: [] as (string | null)[], notKnown: [] as boolean[] };
      const add = vi.fn();
      const onAdded = vi.fn();
      const onLate = vi.fn();
      const shown = { current: true };
      const shownForRef = { current: CARD_SHOWN };
      const submitting = { current: false };
      const isOnline = async () => true;
      const addSerials = screenFunction<() => Promise<void>>(ITEM, 'addSerials', {
        canSubmit: true,
        warehouseId: WAREHOUSE,
        userId: USER,
        itemId: ITEM_ID,
        organizationId: ORG,
        parsed: { serials: ['SN-010', 'SN-011'], errors: [] },
        recheck: false,
        shownForRef,
        submitting,
        setBusy: (v: boolean) => state.busy.push(v),
        setSubmitError: (v: string | null) => state.errors.push(v),
        onNotKnown: (v: boolean) => state.notKnown.push(v),
        onAdded,
        onLate,
        shown,
        addItemSerials: add,
        isOnline,
        supabase: noTableWrites,
        ...over,
      });
      return { state, add, onAdded, onLate, shown, shownForRef, submitting, isOnline, addSerials };
    }

    it('sends the list for the item and warehouse under the organization and account on screen', async () => {
      const s = sheet();
      s.add.mockResolvedValue({ kind: 'saved', added: 2 });
      await s.addSerials();
      expect(s.add).toHaveBeenCalledTimes(1);
      const [input, deps] = s.add.mock.calls[0] as [unknown, { client: unknown; isOnline: unknown }];
      expect(input).toEqual({
        itemId: ITEM_ID,
        warehouseId: WAREHOUSE,
        serials: ['SN-010', 'SN-011'],
        orgId: ORG,
        userId: USER,
        recheck: false,
      });
      expect(deps.client).toBe(noTableWrites);
      expect(deps.isOnline).toBe(s.isOnline);
      expect(s.onAdded).toHaveBeenCalledWith(2);
      expect(s.state.notKnown).toEqual([false]);
      expect(s.state.errors).toEqual([null]);
      expect(s.state.busy).toEqual([true, false]);
    });

    // A refusal says nothing about an earlier try, so it leaves the flag as it
    // is; a try with no clear answer sets it, whatever the read said.
    it.each([
      ['refused', []],
      ['not-saved', [true]],
      ['unconfirmed', [true]],
    ])('%s is said in the sheet, which stays open', async (kind, notKnown) => {
      const s = sheet();
      s.add.mockResolvedValue({ kind, message: 'a sentence' });
      await s.addSerials();
      expect(s.onAdded).not.toHaveBeenCalled();
      expect(s.onLate).not.toHaveBeenCalled();
      expect(s.state.errors).toEqual([null, 'a sentence']);
      expect(s.state.notKnown).toEqual(notKnown);
      expect(s.state.busy).toEqual([true, false]);
      expect(s.submitting.current).toBe(false);
    });

    it('a try after a result that is not known asks for the read whatever the answer', async () => {
      const s = sheet({ recheck: true });
      s.add.mockResolvedValue({ kind: 'unconfirmed', message: 'a sentence' });
      await s.addSerials();
      expect((s.add.mock.calls[0]![0] as { recheck: boolean }).recheck).toBe(true);
      expect(s.state.notKnown).toEqual([true]);
    });

    it('a refused try about another list does not end a result that is not known', async () => {
      const s = sheet({ recheck: true });
      s.add.mockResolvedValue({ kind: 'refused', message: 'a sentence' });
      await s.addSerials();
      expect(s.state.notKnown).toEqual([]);
      expect(s.state.errors).toEqual([null, 'a sentence']);
    });

    it('only a saved add ends a result that is not known', async () => {
      const s = sheet({ recheck: true });
      s.add.mockResolvedValue({ kind: 'saved', added: 2 });
      await s.addSerials();
      expect(s.state.notKnown).toEqual([false]);
      expect(s.onAdded).toHaveBeenCalledWith(2);
    });

    it.each([['not-saved'], ['unconfirmed']])(
      'the sheet closed while the request was out: a %s result has the list read again',
      async (kind) => {
        const s = sheet();
        const out = held<unknown>();
        s.add.mockReturnValueOnce(out.promise);
        const running = s.addSerials();
        s.shown.current = false;
        out.resolve({ kind, message: 'a sentence' });
        await running;
        expect(s.onLate).toHaveBeenCalledTimes(1);
        expect(s.state.notKnown).toEqual([]);
        expect(s.onAdded).not.toHaveBeenCalled();
      },
    );

    it('the sheet closed while the request was out: a refusal reads nothing', async () => {
      const s = sheet();
      const out = held<unknown>();
      s.add.mockReturnValueOnce(out.promise);
      const running = s.addSerials();
      s.shown.current = false;
      out.resolve({ kind: 'refused', message: 'a sentence' });
      await running;
      expect(s.onLate).not.toHaveBeenCalled();
      expect(s.state.notKnown).toEqual([]);
    });

    it('a result for a sheet that is closed: the list is read again; reopened by then: closing it will', () => {
      for (const open of [false, true]) {
        const onAdded = vi.fn();
        const setNotKnown = vi.fn();
        const lateResult = screenFunction<() => void>(ITEM, 'lateResult', {
          openRef: { current: open },
          setNotKnown,
          onAdded,
        });
        lateResult();
        expect(onAdded.mock.calls, String(open)).toEqual(open ? [] : [[0]]);
        expect(setNotKnown.mock.calls, String(open)).toEqual(open ? [[true]] : []);
      }
    });

    it('the sheet’s content knows when it is no longer the one shown', () => {
      const shown = { current: true };
      const cleanup = effectCallback<() => () => void>(ITEM, 'shown.current = false', { shown })();
      expect(shown.current).toBe(true);
      cleanup();
      expect(shown.current).toBe(false);
      const src = code(ITEM).replace(/\s+/g, ' ');
      expect(src).toContain('recheck={notKnown} onNotKnown={setNotKnown} onLate={lateResult} onClose={closeSheet}');
    });

    it('a second tap while the first is out sends nothing more', async () => {
      const s = sheet();
      const out = held<unknown>();
      s.add.mockReturnValueOnce(out.promise);
      const one = s.addSerials();
      await s.addSerials();
      expect(s.add).toHaveBeenCalledTimes(1);
      out.resolve({ kind: 'saved', added: 2 });
      await one;
      expect(s.onAdded).toHaveBeenCalledTimes(1);
    });

    it('an answer that arrives after the organization or account changed is dropped', async () => {
      for (const outcome of [
        { kind: 'saved', added: 2 },
        { kind: 'refused', message: 'x' },
      ]) {
        const s = sheet();
        const out = held<unknown>();
        s.add.mockReturnValueOnce(out.promise);
        const running = s.addSerials();
        s.shownForRef.current = `${USER}:another-organization:${ITEM_ID}`;
        out.resolve(outcome);
        await running;
        expect(s.onAdded).not.toHaveBeenCalled();
        expect(s.state.errors).toEqual([null]);
        expect(s.state.notKnown).toEqual([]);
        expect(s.state.busy).toEqual([true, false]);
        expect(s.submitting.current).toBe(false);
      }
    });

    it('the button is released even when the request throws', async () => {
      const s = sheet();
      s.add.mockRejectedValue(new Error('unexpected'));
      await expect(s.addSerials()).rejects.toThrow('unexpected');
      expect(s.state.busy).toEqual([true, false]);
      expect(s.submitting.current).toBe(false);
    });

    it.each([
      ['the form is not ready', { canSubmit: false }],
      ['no warehouse', { warehouseId: null }],
      ['no account', { userId: null }],
    ])('when %s nothing is sent', async (_label, over) => {
      const s = sheet(over);
      await s.addSerials();
      expect(s.add).not.toHaveBeenCalled();
    });

    it('closing the sheet after a result that is not known reads the list again', () => {
      for (const notKnown of [true, false]) {
        const onAdded = vi.fn();
        const onClose = vi.fn();
        const setNotKnown = vi.fn();
        const closeSheet = screenFunction<() => void>(ITEM, 'closeSheet', {
          notKnown,
          setNotKnown,
          onAdded,
          onClose,
        });
        closeSheet();
        expect(onAdded).toHaveBeenCalledTimes(notKnown ? 1 : 0);
        expect(onClose).toHaveBeenCalledTimes(notKnown ? 0 : 1);
        if (notKnown) expect(setNotKnown).toHaveBeenCalledWith(false);
      }
    });
  });

  it('the card and the sheet are given the account on screen', () => {
    const src = code(ITEM).replace(/\s+/g, ' ');
    expect(src).toContain('organizationId={item.organization_id} userId={user?.id ?? null}');
    // The item is drawn only for the organization on screen.
    expect(src).toContain('if (!item || item.organization_id !== orgId) {');
  });
});
