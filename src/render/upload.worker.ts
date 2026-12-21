// Sends frame batches for the /render page. A fetch with a large body costs the calling thread
// ~25 ms per 8 MB frame in Chrome, so the bytes are transferred here and posted off the main thread.
/** `runner`: the /render tab's id, sent as X-Render-Runner (#103). */
export interface UploadRequest { id: number; url: string; body: ArrayBuffer; runner?: string }
export interface UploadReply { id: number; status: number; error?: string }

/**
 * POSTs one batch and reads the whole response. The body must be read even when the server says
 * OK: an unread Response keeps its request, with the 33 MB batch, alive until a GC, and this
 * worker's tiny JS heap never triggers one. The renderer then grew by ~16 MB a frame and the
 * /render tab hung after ~970 frames (#75).
 */
export async function send(url: string, body: ArrayBuffer, fetcher: typeof fetch = fetch, runner?: string): Promise<Omit<UploadReply, 'id'>> {
  try {
    const r = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...(runner ? { 'X-Render-Runner': runner } : {}) }, body });
    const text = await r.text();
    if (r.ok) return { status: r.status };
    let error: string | undefined;
    try { error = (JSON.parse(text) as { error?: string }).error; } catch { /* not JSON */ }
    return { status: r.status, error: error ?? r.statusText };
  } catch (err) {
    return { status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

// a module, so tests can import send() without a worker scope
if ('WorkerGlobalScope' in globalThis) {
  self.onmessage = async (event: MessageEvent<UploadRequest>) => {
    const { id, url, body, runner } = event.data;
    self.postMessage({ id, ...(await send(url, body, fetch, runner)) } satisfies UploadReply);
  };
}
