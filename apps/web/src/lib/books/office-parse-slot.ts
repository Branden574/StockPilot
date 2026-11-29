/**
 * ONE WORD OR EXCEL FILE PARSED AT A TIME ON EACH SERVER INSTANCE (part 6,
 * stage 6d). mammoth and exceljs hold several times a file's expanded size in
 * memory while they read it (see the expansion ceilings in
 * lib/upload-inspect.ts), and one server instance serves several requests at
 * once. So the two ISBN routes parse one Word or Excel file at a time on each
 * instance. Another waits its turn for at most OFFICE_PARSE_WAIT_MS, behind at
 * most OFFICE_PARSE_MAX_WAITING others; past either it is not parsed, and the
 * route answers "try again in a moment". Nothing waits without bound, and the
 * wait ends well inside either route's own time limit (30 and 60 seconds).
 */
export const OFFICE_PARSE_WAIT_MS = 5_000;
export const OFFICE_PARSE_MAX_WAITING = 4;

interface Waiter {
  resolve: (gotIt: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

let held = false;
const waiting: Waiter[] = [];

function take(waitMs: number): Promise<boolean> {
  if (!held) {
    held = true;
    return Promise.resolve(true);
  }
  if (waiting.length >= OFFICE_PARSE_MAX_WAITING) return Promise.resolve(false);
  return new Promise((resolve) => {
    const waiter: Waiter = {
      resolve,
      timer: setTimeout(() => {
        const at = waiting.indexOf(waiter);
        if (at !== -1) waiting.splice(at, 1);
        resolve(false);
      }, waitMs),
    };
    waiting.push(waiter);
  });
}

function release(): void {
  const next = waiting.shift();
  if (next) {
    // The slot passes straight to the next in line.
    clearTimeout(next.timer);
    next.resolve(true);
    return;
  }
  held = false;
}

export type OfficeParseOutcome<T> = { ran: true; value: T } | { ran: false };

/**
 * `parse` run when the slot is free (or comes free within `waitMs`), the slot
 * given back however it ends; `{ ran: false }` when it did not run.
 */
export async function withOfficeParseSlot<T>(
  parse: () => Promise<T>,
  waitMs: number = OFFICE_PARSE_WAIT_MS,
): Promise<OfficeParseOutcome<T>> {
  if (!(await take(waitMs))) return { ran: false };
  try {
    return { ran: true, value: await parse() };
  } finally {
    release();
  }
}

/** The kinds the slot is for. */
export function isOfficeKind(kind: string | null | undefined): boolean {
  return kind === 'docx' || kind === 'xlsx';
}

/** For tests: whether the slot is held and how many wait. */
export function officeParseSlotState(): { held: boolean; waiting: number } {
  return { held, waiting: waiting.length };
}
