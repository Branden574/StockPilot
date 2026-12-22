/** A buffer sent as a streamed body: a streamed response is not held to the
 *  buffered response size limit, and the bytes are the same. */
export function bufferBody(buf: Uint8Array, chunk = 64 * 1024): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (at >= buf.byteLength) {
          controller.close();
          return;
        }
        controller.enqueue(buf.subarray(at, at + chunk));
        at += chunk;
      },
    },
    { highWaterMark: 0 },
  );
}
