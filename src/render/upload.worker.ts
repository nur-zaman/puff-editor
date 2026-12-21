// Sends frame batches for the /render page. A fetch with a large body costs the calling thread
// ~25 ms per 8 MB frame in Chrome, so the bytes are transferred here and posted off the main thread.
export interface UploadRequest { id: number; url: string; body: ArrayBuffer }
export interface UploadReply { id: number; status: number; error?: string }

self.onmessage = async (event: MessageEvent<UploadRequest>) => {
  const { id, url, body } = event.data;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body });
    const data = r.ok ? null : await r.json().catch(() => ({})) as { error?: string };
    self.postMessage({ id, status: r.status, error: data?.error ?? (r.ok ? undefined : r.statusText) } satisfies UploadReply);
  } catch (err) {
    self.postMessage({ id, status: 0, error: err instanceof Error ? err.message : String(err) } satisfies UploadReply);
  }
};
