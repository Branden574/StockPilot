import { afterEach, describe, expect, it } from 'vitest';

import {
  isOfficeKind,
  OFFICE_PARSE_MAX_WAITING,
  OFFICE_PARSE_WAIT_MS,
  officeParseSlotState,
  withOfficeParseSlot,
} from './office-parse-slot';

// Part 6, stage 6d: one Word or Excel file parsed at a time on each server
// instance, a short bounded wait for the next, and nothing queued without
// bound.

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  expect(officeParseSlotState()).toEqual({ held: false, waiting: 0 });
});

describe('one Word or Excel file parsed at a time', () => {
  it("the wait ends well inside both routes' own time limits", () => {
    expect(OFFICE_PARSE_WAIT_MS).toBeLessThanOrEqual(10_000);
    expect(OFFICE_PARSE_MAX_WAITING).toBeGreaterThan(0);
  });

  it('a parse runs at once when the slot is free, and gives it back', async () => {
    expect(await withOfficeParseSlot(async () => 'text')).toEqual({ ran: true, value: 'text' });
  });

  it('a second waits for the first to finish, then runs', async () => {
    const first = deferred();
    const order: string[] = [];
    const a = withOfficeParseSlot(async () => {
      await first.promise;
      order.push('a');
    });
    const b = withOfficeParseSlot(async () => {
      order.push('b');
    });
    expect(officeParseSlotState()).toEqual({ held: true, waiting: 1 });
    first.resolve();
    expect(await a).toEqual({ ran: true, value: undefined });
    expect(await b).toEqual({ ran: true, value: undefined });
    expect(order).toEqual(['a', 'b']);
  });

  it('one whose wait runs out is not parsed, and the slot still passes on after', async () => {
    const first = deferred();
    const a = withOfficeParseSlot(() => first.promise);
    let ranLate = false;
    const late = await withOfficeParseSlot(async () => {
      ranLate = true;
    }, 20);
    expect(late).toEqual({ ran: false });
    expect(ranLate).toBe(false);
    expect(officeParseSlotState()).toEqual({ held: true, waiting: 0 });
    first.resolve();
    await a;
  });

  it('past the most that may wait, the answer is at once', async () => {
    const first = deferred();
    const a = withOfficeParseSlot(() => first.promise);
    const queued = Array.from({ length: OFFICE_PARSE_MAX_WAITING }, () =>
      withOfficeParseSlot(async () => 'queued'),
    );
    expect(officeParseSlotState()).toEqual({ held: true, waiting: OFFICE_PARSE_MAX_WAITING });
    const started = performance.now();
    expect(await withOfficeParseSlot(async () => 'one more')).toEqual({ ran: false });
    expect(performance.now() - started).toBeLessThan(OFFICE_PARSE_WAIT_MS);
    first.resolve();
    await a;
    for (const q of queued) expect(await q).toEqual({ ran: true, value: 'queued' });
  });

  it('a parse that throws gives the slot back', async () => {
    await expect(
      withOfficeParseSlot(async () => {
        throw new Error('bad file');
      }),
    ).rejects.toThrow('bad file');
    expect(await withOfficeParseSlot(async () => 1)).toEqual({ ran: true, value: 1 });
  });

  it('is for Word and Excel only', () => {
    expect(isOfficeKind('docx')).toBe(true);
    expect(isOfficeKind('xlsx')).toBe(true);
    for (const kind of ['pdf', 'csv', 'txt', 'image', null, undefined])
      expect(isOfficeKind(kind)).toBe(false);
  });
});
