// Progress contains only the work stage and optional original-page numbers.
// Yield a browser task so status changes can paint and queued cancellation
// can run before the next synchronous PDF/QR operation. A microtask is not
// sufficient; individual decoder calls still run to their next boundary.
export async function sealingCheckpoint({ signal, onProgress } = {}, stage, pageNumber, pageCount) {
  signal?.throwIfAborted();
  if (stage) onProgress?.({ stage,
    ...(pageNumber == null ? {} : { pageNumber }),
    ...(pageCount == null ? {} : { pageCount }),
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
}
