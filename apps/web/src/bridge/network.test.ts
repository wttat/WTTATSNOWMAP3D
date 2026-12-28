import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const URL_GLB = './resorts/wanlong/terrain.glb';

/** A response whose body the test feeds by hand. Aborting the request errors the body, as browsers do. */
function heldResponse(init: RequestInit | undefined, headers: Record<string, string> = {}) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  init?.signal?.addEventListener('abort', () => {
    if (open) controller.error(new DOMException('The operation was aborted.', 'AbortError'));
    open = false;
  });
  return {
    response: new Response(body, { status: 200, headers }),
    push(bytes: number) {
      controller.enqueue(new Uint8Array(bytes));
    },
    end() {
      open = false;
      controller.close();
    },
  };
}

/** fetch() that never answers until the request is aborted, like a phone with signal but no data. */
function hangingFetch(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  });
}

async function loader() {
  return import('./assetLoader');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('resort file downloads on a weak connection', () => {
  it('gives up when no response arrives', async () => {
    vi.stubGlobal('fetch', hangingFetch);
    const { fetchBufferWithProgress, STALL_TIMEOUT_MS } = await loader();
    const settled = fetchBufferWithProgress(URL_GLB, 5000, () => {}).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS + 1);
    const err = (await settled) as { name: string; kind: string; message: string };
    expect(err.name).toBe('NetworkError');
    expect(err.kind).toBe('stalled');
    expect(err.message).toBe('网络太慢，20 秒没有收到数据');
  });

  it('gives up when a download stops receiving data part way', async () => {
    let held: ReturnType<typeof heldResponse> | null = null;
    vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
      held = heldResponse(init);
      held.push(1000);
      return held.response;
    });
    const { fetchBufferWithProgress, STALL_TIMEOUT_MS } = await loader();
    const settled = fetchBufferWithProgress(URL_GLB, 5000, () => {}).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS - 1);
    expect(held).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2);
    expect(await settled).toMatchObject({ name: 'NetworkError', kind: 'stalled' });
  });

  it('lets a slow download finish while data keeps arriving', async () => {
    let held!: ReturnType<typeof heldResponse>;
    vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
      held = heldResponse(init);
      return held.response;
    });
    const { fetchBufferWithProgress, STALL_TIMEOUT_MS } = await loader();
    const result = fetchBufferWithProgress(URL_GLB, 4000, () => {});
    // One chunk every 15 s: a minute in total, three times the stall limit
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS - 5000);
      held.push(1000);
    }
    held.end();
    expect((await result).byteLength).toBe(4000);
  });

  it('reports a failed connection as no network', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const { fetchBufferWithProgress } = await loader();
    await expect(fetchBufferWithProgress(URL_GLB, 5000, () => {})).rejects.toMatchObject({
      name: 'NetworkError',
      kind: 'offline',
      message: '网络不可用',
    });
  });

  it('keeps a cancellation an abort rather than a network failure', async () => {
    vi.stubGlobal('fetch', hangingFetch);
    const { fetchBufferWithProgress } = await loader();
    const cancel = new AbortController();
    const settled = fetchBufferWithProgress(URL_GLB, 5000, () => {}, cancel.signal).catch((err: unknown) => err);
    cancel.abort();
    expect(await settled).toMatchObject({ name: 'AbortError' });
  });
});

describe('download progress', () => {
  async function reportsFor(headers: Record<string, string>, expectedBytes: number) {
    let held!: ReturnType<typeof heldResponse>;
    vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
      held = heldResponse(init, headers);
      return held.response;
    });
    const { fetchBufferWithProgress } = await loader();
    const reports: [number, number][] = [];
    const result = fetchBufferWithProgress(URL_GLB, expectedBytes, (loaded, total) => reports.push([loaded, total]));
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(10);
      held.push(1000);
    }
    held.end();
    await result;
    return reports;
  }

  it('measures a gzipped file against its decoded size, not the compressed content-length', async () => {
    // content-length counts compressed bytes; the reader sees 3000 decoded ones
    const reports = await reportsFor({ 'content-encoding': 'gzip', 'content-length': '1000' }, 3000);
    expect(reports).toEqual([
      [1000, 3000],
      [2000, 3000],
      [3000, 3000],
      [3000, 3000],
    ]);
  });

  it('uses content-length when the response is not compressed', async () => {
    const reports = await reportsFor({ 'content-length': '3000' }, 999);
    expect(reports[0]).toEqual([1000, 3000]);
  });
});
