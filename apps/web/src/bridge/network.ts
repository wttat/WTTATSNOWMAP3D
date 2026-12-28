/**
 * Requests made on a mountain often hang instead of failing: the phone shows signal, but no data
 * moves. A watchdog aborts a request once nothing has arrived for a while, so the app can fall back
 * to what it has, while a slow download that keeps receiving data is left to finish.
 */

export type NetworkFailureKind = 'offline' | 'stalled' | 'http';

export class NetworkError extends Error {
  constructor(
    readonly kind: NetworkFailureKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'NetworkError';
  }
}

export function httpError(status: number): NetworkError {
  return new NetworkError('http', `服务器返回 ${status}`, status);
}

export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

export interface StallWatchdog {
  /** Pass to fetch(). Aborted when the watchdog fires or the caller's signal aborts. */
  readonly signal: AbortSignal;
  /** Restarts the timer; call whenever data arrives. */
  kick(): void;
  /** Stops the timer, for a body read whose progress cannot be observed. */
  pause(): void;
  /**
   * Turns an error from fetch() or a body read into a NetworkError. An abort requested by the
   * caller's own signal is returned unchanged, so callers can tell a cancellation from a failure.
   */
  translate(err: unknown): unknown;
  dispose(): void;
}

export function startStallWatchdog(stallMs: number, outer?: AbortSignal): StallWatchdog {
  const controller = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const pause = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const kick = () => {
    pause();
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, stallMs);
  };
  const onOuterAbort = () => controller.abort();

  if (outer?.aborted) controller.abort();
  else outer?.addEventListener('abort', onOuterAbort, { once: true });
  kick();

  return {
    signal: controller.signal,
    kick,
    pause,
    translate(err) {
      if (stalled) {
        return new NetworkError('stalled', `网络太慢，${Math.round(stallMs / 1000)} 秒没有收到数据`);
      }
      if (outer?.aborted || err instanceof NetworkError) return err;
      // fetch() and body reads reject with a TypeError when the connection fails or is lost
      if (err instanceof TypeError) return new NetworkError('offline', '网络不可用');
      return err;
    },
    dispose() {
      pause();
      outer?.removeEventListener('abort', onOuterAbort);
    },
  };
}

/** Reads a whole response body, kicking the watchdog and reporting the byte count as chunks arrive. */
export async function readResponseBody(
  res: Response,
  watchdog: StallWatchdog,
  onChunk?: (loaded: number) => void
): Promise<ArrayBuffer> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    watchdog.pause();
    return res.arrayBuffer();
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    watchdog.kick();
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onChunk?.(loaded);
    }
  }
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

/** navigator.onLine is only trusted when it says offline; true can mean a connection without data. */
export function isKnownOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}
