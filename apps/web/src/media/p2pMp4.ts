import { createHlsSegmentKey, recoverPeerSegment, type HlsPeerTransport, type MovieChunkSample } from './p2pHls';
import type { SegmentProviderOptions } from '../conference/p2pSegmentTransport';
import { segmentQueryHash } from './segmentQueryHash';

export const MP4_BLOCK_SIZE = 1024 * 1024;
const MAX_CACHE_BYTES = 64 * MP4_BLOCK_SIZE;
const MAX_METADATA_BYTES = 8192;
export interface Mp4Metadata {
  v: 1;
  length: number;
  mime: 'video/mp4';
  version: string;
  etag?: string;
  lastModified?: string;
}
export interface Mp4Range { start: number; endExclusive: number }
export class UnsupportedMp4Error extends Error {
  constructor(message: string) { super(message); this.name = 'UnsupportedMp4Error'; }
}

const abortError = () => new DOMException('MP4 request cancelled', 'AbortError');

/** True when the peer path timed out before hello-compatible channels existed. */
export const isMp4PeerStartupMiss = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  return error.message === 'No compatible HLS peer is available'
    || error.message === 'HLS peer transport is not ready';
};

/**
 * Peer-startup metadata budget (aligned with HLS handshake/aggregate bounds).
 * Hard wall-clock deadline aborts in-flight peer/origin metadata when the budget
 * elapses; attempts + short gaps only run inside that ceiling, then native
 * <video> fallback (CORS-range optional). Origin Range probe stays bounded by
 * the same AbortSignal — fallback path is preserved, not unbounded.
 */
export const MP4_PEER_STARTUP_MAX_ATTEMPTS = 3;
export const MP4_PEER_STARTUP_BUDGET_MS = 6000;
/** Backoff after miss 1 and miss 2 before the next metadata() attempt. */
export const MP4_PEER_STARTUP_BACKOFF_MS = [250, 500] as const;

export function mp4PeerStartupBackoffMs(missCount: number): number {
  const index = Math.max(0, missCount - 1);
  return MP4_PEER_STARTUP_BACKOFF_MS[Math.min(index, MP4_PEER_STARTUP_BACKOFF_MS.length - 1)]!;
}

export function canRetryMp4PeerStartup(
  missCount: number,
  startedAtMs: number,
  nowMs = Date.now(),
  budgetMs = MP4_PEER_STARTUP_BUDGET_MS,
): boolean {
  return missCount < MP4_PEER_STARTUP_MAX_ATTEMPTS
    && (nowMs - startedAtMs) < budgetMs;
}

/** Merge abort signals; aborts as soon as any input aborts (including mid-flight). */
export function anyAbortSignal(...signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const onAbort = () => {
    if (!controller.signal.aborted) controller.abort(abortError());
  };
  for (const signal of signals) {
    if (signal.aborted) {
      onAbort();
      break;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return controller.signal;
}

export async function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw abortError();
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolve metadata with a hard wall-clock peer-startup deadline. Hung peer or
 * origin work is aborted when the budget elapses; exhausted hello misses
 * rethrow so playback can fall back to direct <video>.
 */
export async function resolveMp4MetadataWithPeerStartupRetry(
  source: { metadata(signal?: AbortSignal, onPending?: () => void): Promise<Mp4Metadata> },
  signal: AbortSignal,
  options?: {
    onPeerStartupWait?: (info: { attempt: number; elapsedMs: number; reason: string }) => void;
    now?: () => number;
    budgetMs?: number;
    /** Inject wall-clock budget abort (returns cancel). Defaults to setTimeout. */
    scheduleBudgetAbort?: (ms: number, abort: () => void) => () => void;
  },
): Promise<Mp4Metadata> {
  const now = options?.now ?? Date.now;
  const budgetMs = options?.budgetMs ?? MP4_PEER_STARTUP_BUDGET_MS;
  const startedAtMs = now();
  const deadline = new AbortController();
  const linked = anyAbortSignal(signal, deadline.signal);
  let expiresAtMs = startedAtMs + budgetMs;
  const remainingMs = () => Math.max(0, expiresAtMs - now());
  const schedule = options?.scheduleBudgetAbort
    ?? ((ms: number, abort: () => void) => {
      const timer = setTimeout(abort, ms);
      return () => clearTimeout(timer);
    });
  const expire = () => {
    if (!deadline.signal.aborted) deadline.abort(abortError());
  };
  let cancelDeadline = schedule(remainingMs(), expire);
  let demandPending = false;
  const onPending = () => {
    if (demandPending || linked.aborted) return;
    demandPending = true; expiresAtMs = now() + 35_000;
    cancelDeadline(); cancelDeadline = schedule(remainingMs(), expire);
  };
  let missCount = 0;
  try {
    for (;;) {
      if (linked.aborted) throw abortError();
      if (remainingMs() <= 0) throw abortError();
      try {
        return await source.metadata(linked, onPending);
      } catch (error) {
        if (signal.aborted || deadline.signal.aborted || linked.aborted) throw abortError();
        if (!isMp4PeerStartupMiss(error)) throw error;
        missCount += 1;
        const elapsedMs = now() - startedAtMs;
        if (!canRetryMp4PeerStartup(missCount, startedAtMs, now(), budgetMs)) throw error;
        if (remainingMs() <= 0) throw error;
        options?.onPeerStartupWait?.({
          attempt: missCount,
          elapsedMs,
          reason: error instanceof Error ? error.message : 'peer-miss',
        });
        const backoff = Math.min(mp4PeerStartupBackoffMs(missCount), remainingMs());
        await abortableDelay(backoff, linked);
      }
    }
  } finally {
    cancelDeadline();
  }
}
const strongEtag = (value?: string): value is string => !!value && /^"[!#-~\x80-\xff]*"$/.test(value);
const validModified = (value?: string): value is string => !!value &&
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value) &&
  Number.isFinite(Date.parse(value));

/** CORS safelisted response headers remain readable without Access-Control-Expose-Headers. */
const CORS_SAFELISTED_RESPONSE_HEADERS = new Set([
  'cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma',
]);

/**
 * Build a Headers object the way a browser would after CORS filtering.
 * Tests must pass raw CDN headers through this — never assert against unfiltered server maps.
 */
export function browserFilteredCorsHeaders(
  raw: Record<string, string>,
  expose: readonly string[] = [],
): Headers {
  const exposed = new Set(expose.map((name) => name.toLowerCase()));
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    const key = name.toLowerCase();
    if (CORS_SAFELISTED_RESPONSE_HEADERS.has(key) || exposed.has(key)) headers.set(name, value);
  }
  return headers;
}

function parsePositiveLength(value: string | null): number | null {
  if (value == null || !/^\d+$/.test(value)) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) && length > 0 ? length : null;
}

function identityEncodingOrThrow(response: Response): void {
  const encoding = response.headers.get('Content-Encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') {
    throw new UnsupportedMp4Error('Encoded MP4 byte ranges are unsupported');
  }
}

/** If-Range is not CORS-safelisted; only send it when Content-Range was readable or same-origin. */
export function shouldSendMp4IfRange(
  url: string,
  mode: 'exposed' | 'hidden' | 'unknown',
  locationLike: { href: string; origin: string } | null | undefined = typeof location !== 'undefined' ? location : null,
): boolean {
  if (mode === 'hidden') return false;
  if (mode === 'exposed') return true;
  if (!locationLike?.origin) return false;
  try {
    return new URL(url, locationLike.href).origin === locationLike.origin;
  } catch {
    return false;
  }
}

export const mp4ResourceKey = (url: string) => createHlsSegmentKey({ url }).replace(/\|0-0$/, '');
export const mp4MetadataKey = (url: string) => `${mp4ResourceKey(url)}|mp4meta-v1`;
export const mp4BlockKey = (url: string, version: string, start: number, endExclusive: number) =>
  `${mp4ResourceKey(url)}|mp4-v1:${version}|${start}-${endExclusive}`;
export const mp4Version = (length: number, etag = '', lastModified = '') =>
  segmentQueryHash(`${length}\n${etag}\n${lastModified}`);

/** HTTP wire ends are inclusive; the transport/cache uses exclusive ends. */
export function parseRange(header: string | null, length: number): Mp4Range | null {
  if (!Number.isSafeInteger(length) || length <= 0) return null;
  if (header == null) return { start: 0, endExclusive: length };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return Number.isSafeInteger(suffix) && suffix > 0
      ? { start: Math.max(0, length - suffix), endExclusive: length } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : length - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= length || end < start) return null;
  return { start, endExclusive: Math.min(end, length - 1) + 1 };
}

function check(signal: AbortSignal) { if (signal.aborted) throw abortError(); }
function encodeMetadata(meta: Mp4Metadata): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify(meta)).buffer;
}
function decodeMetadata(data: ArrayBuffer): Mp4Metadata {
  if (data.byteLength > MAX_METADATA_BYTES) throw new Error('Invalid MP4 metadata size');
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  if (!value || value.v !== 1 || value.mime !== 'video/mp4' || !Number.isSafeInteger(value.length) || value.length <= 0 ||
      (value.etag !== undefined && (typeof value.etag !== 'string' || value.etag.length > 2048 || /[\r\n]/.test(value.etag))) ||
      (value.lastModified !== undefined && (typeof value.lastModified !== 'string' || value.lastModified.length > 128 || /[\r\n]/.test(value.lastModified))) ||
      value.version !== mp4Version(value.length, value.etag, value.lastModified)) throw new Error('Invalid MP4 metadata');
  if (!strongEtag(value.etag) && !validModified(value.lastModified)) throw new UnsupportedMp4Error('MP4 origin has no stable resource validator');
  return { v: 1, length: value.length, mime: 'video/mp4', version: value.version,
    ...(value.etag ? { etag: value.etag } : {}), ...(value.lastModified ? { lastModified: value.lastModified } : {}) };
}
export async function requestPeerMp4Metadata(transport: HlsPeerTransport, url: string, signal: AbortSignal): Promise<Mp4Metadata | undefined> {
  try {
    const bytes = await transport.requestSegment({ url, key: mp4MetadataKey(url) }, signal);
    if (!signal.aborted) return decodeMetadata(bytes);
  } catch {
    // An unavailable or invalid peer metadata response is a classification miss.
  }
}

function metadataFromParts(length: number, etag?: string, lastModified?: string): Mp4Metadata {
  return decodeMetadata(encodeMetadata({
    v: 1,
    length,
    mime: 'video/mp4',
    version: mp4Version(length, etag, lastModified),
    ...(etag ? { etag } : {}),
    ...(lastModified ? { lastModified } : {}),
  }));
}
async function boundedBody(response: Response, expected: number, signal: AbortSignal): Promise<ArrayBuffer> {
  if (!response.body) throw new Error('Missing MP4 response body');
  const reader = response.body.getReader();
  const output = new Uint8Array(expected);
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      check(signal);
      const chunk = await reader.read();
      check(signal);
      if (chunk.done) break;
      if (size + chunk.value.byteLength > expected) throw new Error('Oversized MP4 range');
      output.set(chunk.value, size); size += chunk.value.byteLength;
    }
    if (size !== expected) throw new Error('Incomplete MP4 range');
    return output.buffer;
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
interface SharedJob<T> { controller: AbortController; promise: Promise<T>; subscribers: number }
export interface P2pMp4Options {
  url: string;
  peerTransport: HlsPeerTransport;
  fetch?: typeof globalThis.fetch;
  onTransport?: (transport: 'peer' | 'origin') => void;
  onMovieChunk?: (sample: MovieChunkSample) => void;
  onDecoderRead?: () => void;
  getDurationSeconds?: () => number;
  getBufferedAheadSeconds?: () => number;
  peerMetadata?: Mp4Metadata;
  seedFromOrigin?: boolean;
}
/** A single source generation. Providers serve only already validated cached bytes. */
export class P2pMp4Source {
  private readonly options: P2pMp4Options;
  private readonly originFetch: typeof globalThis.fetch;
  private readonly jobs = new Map<string, SharedJob<unknown>>();
  private readonly blocks = new Map<string, { data: ArrayBuffer; time: number }>();
  private totalBytes = 0;
  private meta: Mp4Metadata | null = null;
  private metaBytes: ArrayBuffer | null = null;
  /**
   * Whether origin Range responses exposed Content-Range to JS.
   * `hidden` skips If-Range (non-safelisted) to avoid CORS preflight failure.
   * `unknown` is peer-sourced metadata until an origin probe observes headers.
   */
  private rangeHeaderMode: 'exposed' | 'hidden' | 'unknown' = 'unknown';
  /** Full teardown: no provide(), no reads. */
  private cleared = false;
  /** Local playback stopped; validated cache may still be provided to peers. */
  private sealed = false;
  private readAhead: { start: number; paused: boolean; controller: AbortController } | null = null;
  private readAheadStart: number | null = null;
  constructor(options: P2pMp4Options) {
    this.options = options;
    this.originFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    if (options.peerMetadata) {
      this.metaBytes = encodeMetadata(options.peerMetadata);
      this.meta = decodeMetadata(this.metaBytes);
    }
  }
  private alive(signal?: AbortSignal, allowSealed = false) { if (this.cleared || (!allowSealed && this.sealed) || signal?.aborted) throw abortError(); }
  private shared<T>(key: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, allowSealed = false): Promise<T> {
    this.alive(signal, allowSealed);
    let job = this.jobs.get(key) as SharedJob<T> | undefined;
    if (!job) {
      const controller = new AbortController();
      const created: SharedJob<T> = { controller, subscribers: 0, promise: Promise.resolve().then(() => run(controller.signal)) };
      job = created;
      this.jobs.set(key, created);
      void created.promise.finally(() => { if (this.jobs.get(key) === created) this.jobs.delete(key); }).catch(() => {});
    }
    const current = job;
    current.subscribers++;
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      const finish = (error: unknown, value?: T) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', abort);
        current.controller.signal.removeEventListener('abort', abort);
        current.subscribers--;
        if (current.subscribers === 0) {
          if (this.jobs.get(key) === current) this.jobs.delete(key);
          current.controller.abort();
        }
        if (error) reject(error); else resolve(value as T);
      };
      const abort = () => finish(current.controller.signal.aborted ? current.controller.signal.reason : abortError());
      signal?.addEventListener('abort', abort, { once: true });
      current.controller.signal.addEventListener('abort', abort, { once: true });
      current.promise.then(value => {
        try { this.alive(signal, allowSealed); finish(null, value); } catch (error) { finish(error); }
      }, error => finish(error));
    });
  }
  private cache(key: string, data: ArrayBuffer, allowSealed = false) {
    this.alive(undefined, allowSealed);
    const prior = this.blocks.get(key);
    if (prior) { this.totalBytes -= prior.data.byteLength; this.blocks.delete(key); }
    this.blocks.set(key, { data: data.slice(0), time: Date.now() });
    this.totalBytes += data.byteLength;
    for (const [oldKey, value] of this.blocks) {
      if (this.totalBytes <= MAX_CACHE_BYTES) break;
      this.blocks.delete(oldKey); this.totalBytes -= value.data.byteLength;
    }
  }
  /** True when validated metadata or blocks can still be served to peers. */
  hasCachedBytes(): boolean {
    return !this.cleared && (this.metaBytes != null || this.blocks.size > 0);
  }
  provide(key: string): ArrayBuffer | null {
    // Sealed sources keep serving; only clear()/dispose wipes provider bytes.
    if (this.cleared) return null;
    if (key === mp4MetadataKey(this.options.url)) return this.metaBytes?.slice(0) ?? null;
    const entry = this.blocks.get(key);
    if (!entry) return null;
    this.blocks.delete(key); this.blocks.set(key, entry);
    return entry.data.slice(0);
  }
  /** Demand filling never calls the mesh: only this instance's validated URL/version. */
  provideDemand(key: string, options: SegmentProviderOptions): ArrayBuffer | null | Promise<ArrayBuffer | null> {
    const cached = this.provide(key); if (cached) return cached;
    if (this.cleared || options.signal.aborted) return null;
    if (key === mp4MetadataKey(this.options.url)) {
      if (!options.allowOrigin) return null;
      const jobKey = `origin:${key}`;
      if (!this.jobs.has(jobKey) && [...this.jobs.keys()].filter(k => k.startsWith('origin:')).length >= 2) return null;
      options.onPending();
      return this.shared(jobKey, options.signal, async operation => {
        const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), 25_000);
        const linked = anyAbortSignal(operation, deadline.signal);
        try {
          const meta = await this.originMetadataFromRange(linked);
          this.alive(linked, true); this.meta = meta; this.metaBytes = encodeMetadata(meta);
          return this.metaBytes.slice(0);
        } finally { clearTimeout(timer); }
      }, true);
    }
    const meta = this.meta;
    if (!meta) return null;
    const prefix = `${mp4ResourceKey(this.options.url)}|mp4-v1:${meta.version}|`;
    if (!key.startsWith(prefix)) return null;
    const match = /^(\d+)-(\d+)$/.exec(key.slice(prefix.length));
    if (!match) return null;
    const start = Number(match[1]), end = Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start % MP4_BLOCK_SIZE !== 0 || end !== Math.min(start + MP4_BLOCK_SIZE, meta.length) || end <= start) return null;
    if (key !== mp4BlockKey(this.options.url, meta.version, start, end)) return null;
    const jobKey = `origin:${key}`;
    // Cache-only peers may join a Range fetch already underway for this block.
    // They must never start a new origin download.
    if (!options.allowOrigin && !this.jobs.has(jobKey)) return null;
    if (!this.jobs.has(jobKey) && [...this.jobs.keys()].filter(k => k.startsWith('origin:')).length >= 2) return null;
    if (options.allowOrigin) options.onPending();
    return this.originBlock(key, start, end, meta, options.signal);
  }
  private originBlock(key: string, start: number, end: number, meta: Mp4Metadata, signal?: AbortSignal): Promise<ArrayBuffer> {
    const cached = this.provide(key); if (cached) return Promise.resolve(cached);
    return this.shared(`origin:${key}`, signal, async operation => {
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), 25_000);
      const linked = anyAbortSignal(operation, deadline.signal);
      try {
        const headers: Record<string, string> = { Range: `bytes=${start}-${end - 1}` };
        if (shouldSendMp4IfRange(this.options.url, this.rangeHeaderMode)) {
          const validator = strongEtag(meta.etag) ? meta.etag : meta.lastModified;
          if (validator) headers['If-Range'] = validator;
        }
        const fetchBlock = async () => {
          const response = await this.originFetch(this.options.url, { headers, signal: linked, cache: 'no-store' });
          if (response.status !== 206 && response.status !== 416) {
            await response.body?.cancel();
            throw new Error('MP4 range response unavailable');
          }
          this.validateOriginBlockResponse(response, start, end, meta);
          return boundedBody(response, end - start, linked);
        };
        const bytes = await fetchBlock().catch(async (error: unknown) => {
          // Chrome reports a reset HTTP stream as TypeError on fetch or its body.
          // Keep the verified bridge and peer provider alive through one such reset.
          if (!(error instanceof TypeError) || linked.aborted) throw error;
          await abortableDelay(200, linked);
          return fetchBlock();
        });
        this.alive(linked, true);
        this.cache(key, bytes, true);
        this.options.onMovieChunk?.({ unit: 'bytes', start, end, total: meta.length, via: 'origin' });
        return bytes;
      } finally { clearTimeout(timer); }
    }, true);
  }

  /** Stop local reads after direct fallback; keep validated bytes for onward mesh serve. */
  sealForProvider(reason: unknown = abortError()) {
    this.sealed = true;
    this.readAhead?.controller.abort(reason);
    for (const job of this.jobs.values()) job.controller.abort(reason);
    this.jobs.clear();
  }
  private async originMetadataFromRange(operation: AbortSignal): Promise<Mp4Metadata> {
    const response = await this.originFetch(this.options.url, {
      headers: { Range: 'bytes=0-0' },
      signal: operation,
      cache: 'no-store',
    });
    try {
      identityEncodingOrThrow(response);
    } catch (error) {
      await response.body?.cancel();
      throw error;
    }
    // Never treat a 200 as range support — cancel without buffering the body.
    if (response.status === 200) {
      await response.body?.cancel();
      throw new UnsupportedMp4Error('MP4 origin does not support readable byte ranges');
    }
    if (response.status !== 206) {
      await response.body?.cancel();
      throw new UnsupportedMp4Error('MP4 origin does not support readable byte ranges');
    }
    const contentRange = response.headers.get('Content-Range');
    if (contentRange != null) {
      const match = /^bytes 0-0\/(\d+)$/.exec(contentRange);
      if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) <= 0) {
        await response.body?.cancel();
        throw new UnsupportedMp4Error('MP4 origin does not support readable byte ranges');
      }
      await boundedBody(response, 1, operation);
      this.rangeHeaderMode = 'exposed';
      const length = Number(match[1]);
      const etag = response.headers.get('ETag') || undefined;
      const lastModified = response.headers.get('Last-Modified') || undefined;
      return metadataFromParts(length, etag, lastModified);
    }
    // Content-Range present on the wire but hidden by missing Access-Control-Expose-Headers.
    // Content-Length / Last-Modified remain CORS-safelisted; prove range with a 1-byte 206 body.
    const visibleProbeLength = response.headers.get('Content-Length');
    if (visibleProbeLength != null && visibleProbeLength !== '1') {
      await response.body?.cancel();
      throw new UnsupportedMp4Error('MP4 origin does not support readable byte ranges');
    }
    await boundedBody(response, 1, operation);
    check(operation);
    const head = await this.originFetch(this.options.url, {
      method: 'HEAD',
      signal: operation,
      cache: 'no-store',
    });
    try {
      if (head.status !== 200) {
        throw new UnsupportedMp4Error('MP4 origin HEAD probe failed');
      }
      identityEncodingOrThrow(head);
      const length = parsePositiveLength(head.headers.get('Content-Length'));
      if (length == null) {
        throw new UnsupportedMp4Error('MP4 origin Content-Length is unavailable');
      }
      const etag = head.headers.get('ETag') || undefined;
      const lastModified = head.headers.get('Last-Modified') || undefined;
      this.rangeHeaderMode = 'hidden';
      return metadataFromParts(length, etag, lastModified);
    } finally {
      try { await head.body?.cancel(); } catch { /* HEAD has no body */ }
    }
  }
  private rejectInvalidOriginBlock(response: Response): never {
    const error = new Error('MP4 resource changed or range response invalid');
    void response.body?.cancel();
    this.dispose(error);
    throw error;
  }
  private validateOriginBlockResponse(
    response: Response,
    start: number,
    end: number,
    meta: Mp4Metadata,
  ): void {
    try {
      identityEncodingOrThrow(response);
    } catch {
      this.rejectInvalidOriginBlock(response);
    }
    // 200 means the server ignored Range — never accept or buffer it as a block.
    if (response.status !== 206) this.rejectInvalidOriginBlock(response);
    const expectedRange = `bytes ${start}-${end - 1}/${meta.length}`;
    const contentRange = response.headers.get('Content-Range');
    const contentRangeVisible = contentRange != null;
    if (contentRangeVisible) {
      this.rangeHeaderMode = 'exposed';
      if (contentRange !== expectedRange) this.rejectInvalidOriginBlock(response);
    } else {
      // Hidden Content-Range: require exact Content-Length when readable, then exact body bytes.
      this.rangeHeaderMode = this.rangeHeaderMode === 'exposed' ? 'exposed' : 'hidden';
      const visibleLength = parsePositiveLength(response.headers.get('Content-Length'));
      const expectedBytes = end - start;
      if (visibleLength != null && visibleLength !== expectedBytes) this.rejectInvalidOriginBlock(response);
    }
    const etag = response.headers.get('ETag');
    const modified = response.headers.get('Last-Modified');
    // Visible Content-Range legacy: reject only when both sides present and disagree.
    if ((meta.etag && etag && meta.etag !== etag) ||
        (meta.lastModified && modified && meta.lastModified !== modified)) {
      this.rejectInvalidOriginBlock(response);
    }
    if (!contentRangeVisible) {
      // Hidden 206: require ≥1 readable matching stable validator before caching
      // (strong ETag or valid Last-Modified), including when metadata came from a peer.
      const etagMatch = strongEtag(meta.etag) && strongEtag(etag ?? undefined) && meta.etag === etag;
      const modifiedMatch = validModified(meta.lastModified) && validModified(modified ?? undefined)
        && meta.lastModified === modified;
      if (!etagMatch && !modifiedMatch) this.rejectInvalidOriginBlock(response);
    }
  }
  async metadata(signal?: AbortSignal, onPending?: () => void): Promise<Mp4Metadata> {
    this.alive(signal);
    if (this.meta) return { ...this.meta };
    const result = await this.shared(mp4MetadataKey(this.options.url), signal, async operation => {
      this.alive(operation);
      let meta: Mp4Metadata;
      if (this.options.seedFromOrigin) {
        meta = await this.originMetadataFromRange(operation);
        this.alive(operation);
        this.meta = meta;
        this.metaBytes = encodeMetadata(meta);
        return meta;
      }
      try {
        const bytes = await this.options.peerTransport.requestSegment({ key: mp4MetadataKey(this.options.url), url: this.options.url }, operation, onPending);
        this.alive(operation);
        meta = decodeMetadata(bytes);
        // Peer metadata does not prove origin Content-Range exposure; keep unknown until origin probe.
      } catch (peerError) {
        this.alive(operation);
        try {
          meta = await this.originMetadataFromRange(operation);
        } catch (originError) {
          this.alive(operation);
          const request = { key: mp4MetadataKey(this.options.url), url: this.options.url };
          const recovered = await recoverPeerSegment(this.options.peerTransport, request, operation);
          this.alive(operation);
          if (recovered) meta = decodeMetadata(recovered);
          else throw isMp4PeerStartupMiss(peerError) ? peerError : originError;
        }
      }
      this.alive(operation);
      this.meta = meta;
      this.metaBytes = encodeMetadata(meta);
      return meta;
    });
    return { ...result };
  }
  private async block(start: number, meta: Mp4Metadata, signal?: AbortSignal): Promise<ArrayBuffer> {
    const end = Math.min(start + MP4_BLOCK_SIZE, meta.length);
    const key = mp4BlockKey(this.options.url, meta.version, start, end);
    const cached = this.provide(key);
    if (cached) return cached;
    return this.shared(key, signal, async operation => {
      this.alive(operation);
      let bytes: ArrayBuffer;
      let transport: 'peer' | 'origin' = 'peer';
      const request = { key, url: this.options.url, rangeStart: start, rangeEnd: end };
      const ordinal = start / MP4_BLOCK_SIZE;
      const peerTransport = this.options.peerTransport;
      const cooperative = peerTransport.cooperativeOrigin?.(ordinal) != null;
      if (this.options.seedFromOrigin && !cooperative) {
        try {
          const origin = await this.originBlock(key, start, end, meta, operation);
          this.alive(operation);
          this.options.onTransport?.('origin');
          return origin;
        } catch (error) {
          this.alive(operation);
          const recovered = await recoverPeerSegment(this.options.peerTransport, {
            key, url: this.options.url, rangeStart: start, rangeEnd: end,
          }, operation);
          this.alive(operation);
          if (recovered?.byteLength !== end - start) throw error;
          this.cache(key, recovered);
          this.options.onMovieChunk?.({ unit: 'bytes', start, end, total: meta.length, via: 'peer' });
          this.options.onTransport?.('peer');
          return recovered;
        }
      }
      const fetchPeer = async (signal: AbortSignal) => {
        const result = cooperative && peerTransport.requestCooperativeSegment
          ? await peerTransport.requestCooperativeSegment(request, ordinal, signal)
          : await peerTransport.requestSegment(request, signal);
        if (result.byteLength !== end - start) throw new Error('Invalid peer MP4 block length');
        return result;
      };
      const urgent = !cooperative && (this.options.getBufferedAheadSeconds?.() ?? Infinity) < 8;
      try {
        if (urgent) {
          const race = new AbortController();
          const signal = anyAbortSignal(operation, race.signal);
          try {
            const peer = fetchPeer(signal);
            const origin = (async () => {
              await abortableDelay(900, signal);
              return this.originBlock(key, start, end, meta, signal);
            })();
            const winner = await Promise.any([
              peer.then(data => ({ data, via: 'peer' as const })),
              origin.then(data => ({ data, via: 'origin' as const })),
            ]);
            bytes = winner.data;
            transport = winner.via;
          } finally {
            race.abort();
          }
        } else {
          bytes = await fetchPeer(operation);
        }
      } catch {
        this.alive(operation); transport = 'origin';
        try {
          if (urgent) throw new Error('Both urgent MP4 paths failed');
          bytes = await this.originBlock(key, start, end, meta, operation);
        } catch (error) {
          this.alive(operation);
          const recovered = await recoverPeerSegment(this.options.peerTransport, request, operation);
          this.alive(operation);
          if (!recovered || recovered.byteLength !== end - start) throw error;
          bytes = recovered;
          transport = 'peer';
        }
      }
      this.alive(operation);
      this.cache(key, bytes);
      if (transport === 'peer') {
        this.options.onMovieChunk?.({ unit: 'bytes', start, end, total: meta.length, via: 'peer' });
      }
      this.options.onTransport?.(transport);
      return bytes;
    });
  }
  warmPausedPlayback(): void {
    if (this.meta && this.readAheadStart !== null && !this.readAhead?.paused) {
      this.warmNextBlocks(this.readAheadStart, this.meta, true);
    }
  }

  private warmNextBlocks(start: number, meta: Mp4Metadata, paused = false): void {
    if (this.sealed || this.cleared || start >= meta.length) return;
    const transport = this.options.peerTransport;
    const cooperative = Boolean(transport.requestCooperativeSegment && transport.cooperativeOrigin?.(start / MP4_BLOCK_SIZE) != null);
    const warmPeerCacheOnly = paused && !cooperative && Boolean(transport.requestCachedSegment);
    if (!cooperative && !this.options.seedFromOrigin && !warmPeerCacheOnly) return;
    const duration = this.options.getDurationSeconds?.() ?? 0;
    const estimated = Number.isFinite(duration) && duration > 0 ? Math.ceil(45 * meta.length / duration / MP4_BLOCK_SIZE) : 4;
    const blocks = Math.min(32, Math.max(4, estimated));
    const previous = this.readAhead;
    if (previous && (!paused || previous.paused) && Math.abs(start - previous.start) <= 4 * MP4_BLOCK_SIZE) return;
    previous?.controller.abort();
    const job = { start, paused, controller: new AbortController() };
    this.readAhead = job;
    void (async () => {
      const limit = Math.min(start + blocks * MP4_BLOCK_SIZE, meta.length);
      const warmAssignedOrigin = async () => {
        for (let offset = start; offset < limit; offset += MP4_BLOCK_SIZE) {
          this.alive(job.controller.signal);
          if (cooperative ? transport.cooperativeOrigin?.(offset / MP4_BLOCK_SIZE) !== 'local' : !this.options.seedFromOrigin) continue;
          const end = Math.min(offset + MP4_BLOCK_SIZE, meta.length);
          const key = mp4BlockKey(this.options.url, meta.version, offset, end);
          if (this.blocks.has(key) || this.jobs.has(key)) continue;
          if (cooperative && transport.requestCooperativeSegment) {
            const request = { key, url: this.options.url, rangeStart: offset, rangeEnd: end };
            const bytes = await transport.requestCooperativeSegment(request, offset / MP4_BLOCK_SIZE,
              job.controller.signal, { cacheOnly: true }).catch(() => null);
            this.alive(job.controller.signal);
            if (this.blocks.has(key) || this.jobs.has(key)) continue;
            if (bytes?.byteLength === end - offset) {
              this.cache(key, bytes);
              this.options.onMovieChunk?.({ unit: 'bytes', start: offset, end, total: meta.length, via: 'peer' });
              continue;
            }
            if (transport.cooperativeOrigin?.(offset / MP4_BLOCK_SIZE) !== 'local') continue;
          }
          await this.originBlock(key, offset, end, meta, job.controller.signal);
        }
      };
      // Pipeline the next blocks so a full request round trip cannot gate each MiB.
      const peerWorkers = 2;
      const warmFromPeerCaches = async (worker: number) => {
        if (!cooperative && (!warmPeerCacheOnly || this.options.seedFromOrigin)) return;
        for (let offset = start + worker * MP4_BLOCK_SIZE; offset < limit; offset += peerWorkers * MP4_BLOCK_SIZE) {
          this.alive(job.controller.signal);
          const ordinal = offset / MP4_BLOCK_SIZE;
          if (cooperative && transport.cooperativeOrigin?.(ordinal) !== 'remote') continue;
          const end = Math.min(offset + MP4_BLOCK_SIZE, meta.length);
          const key = mp4BlockKey(this.options.url, meta.version, offset, end);
          if (this.blocks.has(key) || this.jobs.has(key)) continue;
          const request = { key, url: this.options.url, rangeStart: offset, rangeEnd: end };
          const peerRequest = cooperative
            ? transport.requestCooperativeSegment?.(request, ordinal, job.controller.signal, { cacheOnly: !paused })
            : transport.requestCachedSegment?.(request, job.controller.signal);
          const bytes = await peerRequest?.catch(() => null);
          this.alive(job.controller.signal);
          if (bytes?.byteLength !== end - offset || this.blocks.has(key) || this.jobs.has(key)) continue;
          this.cache(key, bytes);
          this.options.onMovieChunk?.({ unit: 'bytes', start: offset, end, total: meta.length, via: 'peer' });
        }
      };
      await Promise.allSettled([warmAssignedOrigin(), ...Array.from({ length: peerWorkers }, (_, worker) => warmFromPeerCaches(worker))]);
    })().catch(() => undefined).finally(() => {
      if (this.readAhead === job) this.readAhead = null;
    });
  }

  /** At most one MiB per call, allowing bounded SW streaming with backpressure. */
  async read(start: number, endExclusive: number, signal?: AbortSignal): Promise<ArrayBuffer> {
    this.alive(signal);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endExclusive) || start < 0 || endExclusive <= start || endExclusive - start > MP4_BLOCK_SIZE)
      throw new RangeError('Invalid MP4 read bounds');
    const meta = await this.metadata(signal);
    if (endExclusive > meta.length) throw new RangeError('MP4 read exceeds file');
    const output = new Uint8Array(endExclusive - start);
    for (let blockStart = Math.floor(start / MP4_BLOCK_SIZE) * MP4_BLOCK_SIZE; blockStart < endExclusive; blockStart += MP4_BLOCK_SIZE) {
      this.alive(signal);
      const bytes = await this.block(blockStart, meta, signal);
      this.alive(signal);
      const from = Math.max(start, blockStart), to = Math.min(endExclusive, blockStart + bytes.byteLength);
      output.set(new Uint8Array(bytes, from - blockStart, to - from), from - start);
    }
    this.readAheadStart = Math.ceil(endExclusive / MP4_BLOCK_SIZE) * MP4_BLOCK_SIZE;
    this.warmNextBlocks(this.readAheadStart, meta);
    this.options.onDecoderRead?.();
    return output.buffer;
  }
  dispose(reason: unknown = abortError()) {
    this.sealed = true;
    this.readAhead?.controller.abort();
    this.readAhead = null;
    this.cleared = true;
    for (const job of this.jobs.values()) job.controller.abort(reason);
    this.jobs.clear(); this.blocks.clear(); this.totalBytes = 0; this.meta = null; this.metaBytes = null;
    this.rangeHeaderMode = 'unknown';
  }
}
