import { afterEach, describe, expect, it, vi } from 'vitest';

// A build bundles the slot into each ISBN route; two copies of the module
// must still be ONE slot per process.

type Copy = typeof import('./office-parse-slot');

async function twoCopies(): Promise<[Copy, Copy]> {
  vi.resetModules();
  const first = await import('./office-parse-slot');
  vi.resetModules();
  const second = await import('./office-parse-slot');
  expect(second).not.toBe(first);
  return [first, second];
}

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('stockpilot.office-parse-slot.state.v1')];
});

describe('the Office parse slot is shared by every copy of the module', () => {
  it('a parse in one copy holds the slot for the other, which waits its turn', async () => {
    const [first, second] = await twoCopies();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const order: string[] = [];
    const a = first.withOfficeParseSlot(async () => {
      order.push('a start');
      await gate;
      order.push('a end');
      return 'a';
    });
    await vi.waitFor(() => expect(first.officeParseSlotState().held).toBe(true));
    expect(second.officeParseSlotState()).toEqual({ held: true, waiting: 0 });
    const b = second.withOfficeParseSlot(async () => {
      order.push('b');
      return 'b';
    });
    await vi.waitFor(() => expect(first.officeParseSlotState().waiting).toBe(1));
    expect(order).toEqual(['a start']);
    release();
    expect(await a).toEqual({ ran: true, value: 'a' });
    expect(await b).toEqual({ ran: true, value: 'b' });
    expect(order).toEqual(['a start', 'a end', 'b']);
    expect(second.officeParseSlotState()).toEqual({ held: false, waiting: 0 });
  });

  it('the waiting line is shared: the cap counts waiters from both copies', async () => {
    const [first, second] = await twoCopies();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const holder = first.withOfficeParseSlot(() => gate);
    await vi.waitFor(() => expect(first.officeParseSlotState().held).toBe(true));
    const waiters = Array.from({ length: first.OFFICE_PARSE_MAX_WAITING }, (_, i) =>
      (i % 2 ? first : second).withOfficeParseSlot(async () => i, 60_000),
    );
    await vi.waitFor(() =>
      expect(second.officeParseSlotState().waiting).toBe(first.OFFICE_PARSE_MAX_WAITING),
    );
    expect(await first.withOfficeParseSlot(async () => 'x')).toEqual({ ran: false });
    release();
    await holder;
    await Promise.all(waiters);
    expect(first.officeParseSlotState()).toEqual({ held: false, waiting: 0 });
  });
});
