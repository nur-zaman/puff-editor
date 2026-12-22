// The /render page's upload worker (#75): every response body is read, also on success.
import { describe, expect, test, vi } from 'vitest';
import { send } from '../src/render/upload.worker';

const response = (status: number, body: string) => {
  const r = new Response(body, { status, statusText: status === 200 ? 'OK' : 'Conflict' });
  return Object.assign(r, { text: vi.fn(() => Response.prototype.text.call(r)) });
};
const fetching = (r: () => Promise<Response>) => r as unknown as typeof fetch;

describe('upload worker', () => {
  test('reads the body of an OK response (an unread one kept every 33 MB batch alive)', async () => {
    const r = response(200, '{"frames":4}');
    const fetcher = vi.fn(async () => r);
    const body = new ArrayBuffer(8);
    expect(await send('/api/x', body, fetcher as unknown as typeof fetch)).toEqual({ status: 200 });
    expect(fetcher).toHaveBeenCalledWith('/api/x', expect.objectContaining({ method: 'POST', body }));
    expect(r.text).toHaveBeenCalledTimes(1);
  });

  test('names the /render tab that sends the frames, so the server refuses a tab without the job (#103)', async () => {
    const fetcher = vi.fn(async () => response(200, '{}'));
    await send('/api/x', new ArrayBuffer(4), fetcher as unknown as typeof fetch, 'tab-1');
    expect(fetcher).toHaveBeenCalledWith('/api/x', expect.objectContaining({ headers: { 'Content-Type': 'application/octet-stream', 'X-Render-Runner': 'tab-1' } }));
  });

  test('reports the server error, a non-JSON error and a network failure', async () => {
    expect(await send('/x', new ArrayBuffer(1), fetching(async () => response(409, '{"error":"The job was cancelled."}'))))
      .toEqual({ status: 409, error: 'The job was cancelled.' });
    expect(await send('/x', new ArrayBuffer(1), fetching(async () => response(409, 'oops')))).toEqual({ status: 409, error: 'Conflict' });
    expect(await send('/x', new ArrayBuffer(1), fetching(async () => { throw new TypeError('Failed to fetch'); }))).toEqual({ status: 0, error: 'Failed to fetch' });
  });
});
