import { csvMetaLine } from '../csv';

/**
 * A CSV written page by page, for an export too big to hold in one string.
 *
 * What a person gets:
 *   - A complete file is exactly the header and the rows, joined by line
 *     feeds, with no last line added: the same bytes the buffered writer
 *     gives for the same rows.
 *   - A file that reached its stated limit ends with one line that says so,
 *     and the stream closes normally.
 *   - A file whose read did not finish (a page failed, the time budget passed)
 *     ends with one line that says so, and then the stream ERRORS: a browser
 *     that is saving it sees the read fail and keeps no partial file.
 *
 * The first page is read by the caller before this is built, so a failure
 * there is a normal answer with a status. The next page is read only when the
 * reader asks for it (the stream holds nothing back), and a closed connection
 * stops the reads.
 */

export interface CsvPage<Row> {
  rows: Row[];
  /** The cursor of the page after this one, or null when this was the last. */
  next: string | null;
}

export interface CsvStreamOptions<Row> {
  headerLine: string;
  rowLine: (row: Row) => string;
  /** The first page, already read. */
  firstPage: CsvPage<Row>;
  readPage: (cursor: string) => Promise<CsvPage<Row>>;
  /** Rows the view had when the export started. */
  total: number;
  /** Most rows the file holds. */
  limit: number;
  /** Epoch milliseconds after which no further page is read. */
  deadlineAt: number;
  now?: () => number;
  signal?: AbortSignal;
  /** Told once when a read did not finish. */
  onFailure?: (error: unknown, written: number) => void;
}

const num = (value: number): string => value.toLocaleString('en-US');

export function limitLine(limit: number, total: number): string {
  return csvMetaLine(
    `INCOMPLETE: stopped at ${num(limit)} rows. ${num(total)} rows matched. Narrow the filters and export again.`,
  );
}

export function unfinishedLine(written: number, total: number): string {
  return csvMetaLine(
    `INCOMPLETE: this file stops after ${num(written)} of ${num(total)} rows because the read did not finish. Export again.`,
  );
}

export function streamCsvPages<Row>(opts: CsvStreamOptions<Row>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const now = opts.now ?? Date.now;
  let state: 'first' | 'pages' | 'failing' | 'done' = 'first';
  let cursor: string | null = opts.firstPage.next;
  let written = 0;
  let failure: unknown = null;
  let cancelled = false;
  // Settles when the client is gone (the stream was cancelled or the request
  // was aborted), so a page read that is still waiting never holds the pull.
  let leave!: () => void;
  const gone = new Promise<'gone'>((resolve) => {
    leave = () => resolve('gone');
  });
  opts.signal?.addEventListener('abort', leave, { once: true });
  const clientLeft = () => cancelled || opts.signal?.aborted === true;

  /** Lines of `page` that fit under the limit, each led by a line feed. */
  function take(rows: Row[]): { text: string; more: boolean } {
    const room = Math.max(0, opts.limit - written);
    const kept = rows.length > room ? rows.slice(0, room) : rows;
    let text = '';
    for (const row of kept) text += `\n${opts.rowLine(row)}`;
    written += kept.length;
    return { text, more: rows.length > room };
  }

  function fail(error: unknown): string {
    state = 'failing';
    failure = error;
    try {
      opts.onFailure?.(error, written);
    } catch {
      // Reporting never changes what the person gets.
    }
    return `\n${unfinishedLine(written, opts.total)}`;
  }

  /** Reads one page, or says why not (a passed deadline reads nothing). */
  async function pageAfter(c: string): Promise<CsvPage<Row>> {
    if (now() > opts.deadlineAt) throw new Error('The export ran out of time.');
    const read = opts.readPage(c);
    // A read that answers or fails after the client left is not awaited by
    // anyone: it must not become an unhandled rejection.
    read.catch(() => {});
    const result = await Promise.race([read, gone]);
    if (result === 'gone') throw new Error('The client left.');
    return result;
  }

  /** The client left while a page was being read: end quietly, report nothing. */
  function leaveQuietly(controller: ReadableStreamDefaultController<Uint8Array>) {
    cancelled = true;
    state = 'done';
    try {
      controller.close();
    } catch {
      // already closed by the cancel
    }
  }

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (cancelled || opts.signal?.aborted) {
          cancelled = true;
          if (state !== 'done') controller.close();
          state = 'done';
          return;
        }
        if (state === 'done') return;
        if (state === 'failing') {
          state = 'done';
          controller.error(failure);
          return;
        }

        let text = '';
        if (state === 'first') {
          state = 'pages';
          const head = take(opts.firstPage.rows);
          text = opts.headerLine + head.text;
          if (head.more) {
            state = 'done';
            controller.enqueue(encoder.encode(`${text}\n${limitLine(opts.limit, opts.total)}`));
            controller.close();
            return;
          }
        } else {
          let page: CsvPage<Row>;
          try {
            if (cursor === null) throw new Error('No page to read.');
            page = await pageAfter(cursor);
          } catch (e) {
            if (clientLeft()) return leaveQuietly(controller);
            controller.enqueue(encoder.encode(fail(e)));
            return;
          }
          if (clientLeft()) return leaveQuietly(controller);
          const chunk = take(page.rows);
          text = chunk.text;
          cursor = page.next;
          if (chunk.more) {
            state = 'done';
            controller.enqueue(encoder.encode(`${text}\n${limitLine(opts.limit, opts.total)}`));
            controller.close();
            return;
          }
        }

        if (cursor === null) {
          state = 'done';
          controller.enqueue(encoder.encode(text));
          controller.close();
          return;
        }

        // At the limit with pages left: one more look tells a set of exactly
        // the limit (complete) from a bigger one (stopped).
        if (written >= opts.limit) {
          try {
            const peek = await pageAfter(cursor);
            if (peek.rows.length === 0) {
              state = 'done';
              controller.enqueue(encoder.encode(text));
              controller.close();
              return;
            }
            state = 'done';
            controller.enqueue(encoder.encode(`${text}\n${limitLine(opts.limit, opts.total)}`));
            controller.close();
            return;
          } catch (e) {
            if (clientLeft()) return leaveQuietly(controller);
            controller.enqueue(encoder.encode(text + fail(e)));
            return;
          }
        }

        controller.enqueue(encoder.encode(text));
      },
      cancel() {
        cancelled = true;
        leave();
      },
    },
    { highWaterMark: 0 },
  );
}
