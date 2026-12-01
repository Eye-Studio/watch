import type {
  FragmentLoaderContext,
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderStats,
  PlaylistLoaderContext,
} from 'hls.js';
import { p2pLog } from './p2pDebug';
import type { SegmentProviderOptions } from '../conference/p2pSegmentTransport';
import { segmentQueryHash } from './segmentQueryHash';
import {
  configurePreparedOriginRangePlaylist,
  fetchPreparedOriginByRanges,
  isPreparedOriginRangeAbortError,
  isPreparedOriginRangeAuthError,
  isPreparedOriginAuthorizationStatus,
  isPreparedOriginPackageSegment,
  PreparedOriginRangeAuthError,
  isPreparedOriginRangeUnsupportedError,
  isQualifiedPreparedOriginRangeUrl,
  notePreparedOriginRangeUnsupported,
} from './preparedOriginRange';

export type HlsPeerMode = 'seed' | 'peer';

export interface HlsSegmentRequest {
  key: string;
  url: string;
  rangeStart?: number;
  rangeEnd?: number;
}

export interface CachedHlsSegment extends HlsSegmentRequest {
  data: ArrayBuffer;
  mediaStartSeconds: number;
  mediaDurationSeconds: number;
  cachedAtMs: number;
  isInitializationSegment?: boolean;
  acquiredVia?: 'origin' | 'peer';
}

export interface MovieChunkSample {
  unit: 'seconds' | 'bytes';
  start: number;
  end: number;
  total: number;
  via: 'origin' | 'peer';
}

export function selectMovieOrigin(local: string, peers: readonly string[], seed: string | undefined): string | null {
  if (!local || !seed || !peers.length) return null;
  return seed === local || peers.includes(seed) ? seed : null;
}

export interface HlsPeerTransport {
  cooperativeOrigin?(ordinal: number): 'local' | 'remote' | null;
  requestCooperativeSegment?(request: HlsSegmentRequest, ordinal: number, signal: AbortSignal, options?: { cacheOnly?: boolean }): Promise<ArrayBuffer>;
  requestCachedSegment?(request: HlsSegmentRequest, signal: AbortSignal): Promise<ArrayBuffer>;
  requestSegment(request: HlsSegmentRequest, signal: AbortSignal, onPending?: () => void): Promise<ArrayBuffer>;
  recoverSegment?(request: HlsSegmentRequest, signal: AbortSignal): Promise<ArrayBuffer>;
  publishSegment?(segment: CachedHlsSegment): void | Promise<void>;
}

/** Recheck the same resource after HTTP failure without stranding the player. */
export function recoverPeerSegment(
  transport: HlsPeerTransport,
  request: HlsSegmentRequest,
  signal: AbortSignal,
): Promise<ArrayBuffer | undefined> {
  const recover = transport.recoverSegment;
  if (!recover || signal.aborted) return Promise.resolve(undefined);
  const controller = new AbortController();
  return new Promise<ArrayBuffer | undefined>(resolve => {
    let done = false;
    const finish = (data?: ArrayBuffer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      controller.abort();
      resolve(data);
    };
    const cancel = () => finish();
    const timer = setTimeout(cancel, 3_000);
    signal.addEventListener('abort', cancel, { once: true });
    void recover(request, controller.signal).then(finish, cancel);
  });
}

export interface HlsSegmentStoreOptions {
  /** Keep at least this much media behind the newest cached segment. */
  retentionSeconds?: number;
  /** Safety valve for malformed playlists whose timestamps never advance. */
  maxBytes?: number;
}

const copyArrayBuffer = (value: ArrayBuffer) => value.slice(0);

export const createHlsSegmentKey = ({
  url,
  rangeStart,
  rangeEnd,
}: Omit<HlsSegmentRequest, 'key'>): string => {
  let stableUrl = url;
  let rawQuery = '';
  try {
    const parsed = new URL(url, globalThis.location?.href);
    stableUrl = `${parsed.origin}${parsed.pathname}`;
    rawQuery = parsed.search.slice(1);
  } catch {
    const withoutFragment = url.split('#', 1)[0] ?? url;
    const separator = withoutFragment.indexOf('?');
    stableUrl = separator < 0 ? withoutFragment : withoutFragment.slice(0, separator);
    rawQuery = separator < 0 ? '' : withoutFragment.slice(separator + 1);
  }
  // Queries can select different segments. Preserve their full identity without
  // exposing signed tokens in channel messages or diagnostic cache keys.
  if (rawQuery) stableUrl += `?qsha256=${segmentQueryHash(rawQuery)}`;
  return `${stableUrl}|${rangeStart ?? 0}-${rangeEnd ?? 0}`;
};

export const createHlsSegmentRequest = (
  context: Pick<FragmentLoaderContext, 'url' | 'rangeStart' | 'rangeEnd'>,
): HlsSegmentRequest => ({
  url: context.url,
  rangeStart: context.rangeStart,
  rangeEnd: context.rangeEnd,
  key: createHlsSegmentKey(context),
});

export const createHlsPlaylistKey = (url: string): string =>
  `${createHlsSegmentKey({ url })}|hls-playlist-v1`;

const MAX_PLAYLIST_BYTES = 256 * 1024;
const MAX_PLAYLISTS = 16;
const PLAYLIST_TTL_MS = 5 * 60_000;

function isHttpPlaylistUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

class PreparedOriginDemandFailed extends Error {}

async function fetchOrdinaryHlsDemand(
  descriptor: Omit<CachedHlsSegment, 'data' | 'cachedAtMs'>,
  ranged: boolean,
  start: number,
  end: number | undefined,
  signal: AbortSignal,
  fetchOrigin: typeof fetch,
  generation: number,
  currentGeneration: () => number,
): Promise<ArrayBuffer> {
  const response = await fetchOrigin(descriptor.url, {
    signal,
    cache: 'no-store',
    ...(ranged ? { headers: { Range: `bytes=${start}-${(end as number) - 1}` } } : {}),
  });
  const protectedSegment = isPreparedOriginPackageSegment(descriptor.url, start, end, {
    isInitializationSegment: descriptor.isInitializationSegment,
  });
  if (protectedSegment && isPreparedOriginAuthorizationStatus(response.status)) {
    await response.body?.cancel().catch(() => {});
    throw new PreparedOriginRangeAuthError(response.status);
  }
  const expected = ranged ? (end as number) - start : null;
  if ((!ranged && response.status !== 200) || (ranged && (response.status !== 206 || response.headers.get('Content-Range')?.split('/')[0] !== `bytes ${start}-${(end as number) - 1}`))) {
    await response.body?.cancel(); throw new Error('Invalid HLS demand response');
  }
  const length = Number(response.headers.get('Content-Length'));
  if (length > 32 * 1024 * 1024 || (expected != null && length > 0 && length !== expected)) {
    await response.body?.cancel(); throw new Error('HLS demand response exceeds bounds');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing HLS demand body');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > 32 * 1024 * 1024 || (expected != null && size > expected)) throw new Error('Oversized HLS demand body');
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (signal.aborted || generation !== currentGeneration() || (expected != null && size !== expected)) {
    throw new Error('Stale or incomplete HLS demand');
  }
  const assembled = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { assembled.set(chunk, offset); offset += chunk.byteLength; }
  return assembled.buffer;
}

function playlistResources(text: string, baseUrl: string): string[] | undefined {
  const resources: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const attributes = [...line.matchAll(/URI="([^"]+)"/g)];
    if (line.startsWith('#') && line.includes('URI=') && attributes.length === 0) return;
    const refs = line.startsWith('#') ? attributes.map(([, uri]) => uri) : [line];
    for (const ref of refs) {
      try {
        const url = new URL(ref, baseUrl).href;
        if (!isHttpPlaylistUrl(url)) return;
        resources.push(url);
      } catch { return; }
    }
  }
  return resources;
}

function shareablePlaylist(text: string, baseUrl: string): { resources: string[]; vod: boolean } | undefined {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  if (text.includes('\0') || lines[0] !== '#EXTM3U' || lines.some(line => line.startsWith('#EXT-X-DEFINE:'))) return;
  const resources = playlistResources(text, baseUrl);
  const master = lines.some(line => line.startsWith('#EXT-X-STREAM-INF:') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF:'));
  const media = lines.includes('#EXT-X-ENDLIST') && lines.some(line => line.startsWith('#EXTINF:'));
  if (resources?.length && master !== media) return { resources, vod: media };
}

export class HlsSegmentStore {
  private readonly retentionSeconds: number;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, CachedHlsSegment>();
  private totalBytes = 0;
  private readonly playlists = new Map<string, { data: ArrayBuffer; expiresAt: number; variants: string[] }>();
  private readonly originResources = new Set<string>();
  private readonly originPlaylists = new Set<string>();

  trustOriginPlaylist(finalUrl: string, text: string): void {
    for (const url of playlistResources(text, finalUrl) ?? []) {
      this.originResources.add(url);
      if (this.originResources.size > 8192) this.originResources.delete(this.originResources.values().next().value!);
    }
  }

  isOriginResource(url: string): boolean {
    return this.originResources.has(url);
  }

  markOriginPlaylist(requestUrl: string, finalUrl: string, text: string): void {
    this.trustOriginPlaylist(finalUrl, text);
    this.originPlaylists.add(requestUrl);
    if (this.originPlaylists.size > 64) this.originPlaylists.delete(this.originPlaylists.values().next().value!);
  }

  async verifyOriginPlaylist(url: string, signal: AbortSignal): Promise<void> {
    if (this.originPlaylists.has(url) || signal.aborted) return;
    const generation = this.generation;
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok || Number(response.headers.get('Content-Length')) > MAX_PLAYLIST_BYTES) {
      await response.body?.cancel();
      return;
    }
    const reader = response.body?.getReader();
    if (!reader) return;
    const bytes = new Uint8Array(MAX_PLAYLIST_BYTES);
    let length = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        if (length + result.value.length > bytes.length) return;
        bytes.set(result.value, length);
        length += result.value.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (signal.aborted || generation !== this.generation) return;
    this.markOriginPlaylist(url, response.url || url, new TextDecoder().decode(bytes.subarray(0, length)));
  }

  rememberPlaylist(requestUrl: string, finalUrl: string, text: string): void {
    if (!isHttpPlaylistUrl(requestUrl) || !isHttpPlaylistUrl(finalUrl)) return;
    const key = createHlsPlaylistKey(requestUrl);
    // A formerly static URL can switch to a live playlist.
    this.playlists.delete(key);
    if (text.length > MAX_PLAYLIST_BYTES) return;
    const playlist = shareablePlaylist(text, finalUrl);
    if (!playlist) return;
    const bytes = new TextEncoder().encode(JSON.stringify({ url: finalUrl, text }));
    if (bytes.byteLength > MAX_PLAYLIST_BYTES) return;
    this.playlists.set(key, {
      data: bytes.buffer as ArrayBuffer,
      // A paused VOD never has to reload its manifest before it can serve a new peer.
      expiresAt: playlist.vod ? Infinity : Date.now() + PLAYLIST_TTL_MS,
      variants: playlist.vod ? [] : playlist.resources.map(createHlsPlaylistKey),
    });
    while (this.playlists.size > MAX_PLAYLISTS) this.playlists.delete(this.playlists.keys().next().value!);
  }
  getPlaylist(key: string): ArrayBuffer | null {
    const playlist = this.playlists.get(key);
    if (!playlist) return null;
    if (Date.now() < playlist.expiresAt ||
        playlist.variants.some(variant => this.playlists.get(variant)?.expiresAt === Infinity)) {
      return copyArrayBuffer(playlist.data);
    }
    this.playlists.delete(key);
    return null;
  }

  private readonly known = new Map<string, Omit<CachedHlsSegment, 'data' | 'cachedAtMs'>>();
  private readonly demandJobs = new Map<string, { controller: AbortController; promise: Promise<ArrayBuffer | null>; subscribers: number }>();
  private generation = 0;
  private originObserver: ((segment: CachedHlsSegment) => void) | null = null;

  observeOriginAcquisitions(listener: (segment: CachedHlsSegment) => void): () => void {
    this.originObserver = listener;
    return () => { if (this.originObserver === listener) this.originObserver = null; };
  }

  hasFragmentOrOriginJob(key: string): boolean {
    return this.entries.has(key) || this.demandJobs.has(key);
  }

  /**
   * Bind the authenticated prepared index.m3u8 URL for optional Range origin fills.
   * Pass null to clear; changing the URL resets the prior binding.
   */
  configurePreparedOriginRanges(playlistUrl: string | null): void {
    configurePreparedOriginRangePlaylist(playlistUrl);
  }

  /** Only descriptors discovered in this source's own playlist may trigger HTTP. */
  register(segment: Omit<CachedHlsSegment, 'data' | 'cachedAtMs'>) {
    if (segment.key !== createHlsSegmentKey(segment) || !/^https?:\/\//i.test(segment.url)) return;
    this.known.delete(segment.key); this.known.set(segment.key, { ...segment });
    while (this.known.size > 8192) this.known.delete(this.known.keys().next().value!);
  }

  provide(key: string, options: SegmentProviderOptions, fetchOrigin: typeof fetch = globalThis.fetch): ArrayBuffer | null | Promise<ArrayBuffer | null> {
    const playlist = this.getPlaylist(key);
    if (playlist) return playlist;
    const cached = this.get(key);
    if (cached) return cached.data;
    const descriptor = this.known.get(key);
    if (!options.allowOrigin || !descriptor || options.signal.aborted) return null;
    let job = this.demandJobs.get(key);
    if (!job) {
      if (this.demandJobs.size >= 2) return null;
      const controller = new AbortController(), generation = this.generation;
      const timer = setTimeout(() => controller.abort(), 25_000);
      const promise = (async () => {
        const start = descriptor.rangeStart ?? 0, end = descriptor.rangeEnd;
        const ranged = end != null && end > start;
        const fetchOrdinary = async () => {
          try {
            return await fetchOrdinaryHlsDemand(descriptor, ranged, start, end, controller.signal,
              fetchOrigin, generation, () => this.generation);
          } catch (error) {
            if (controller.signal.aborted || isPreparedOriginRangeAuthError(error)
              || !isPreparedOriginPackageSegment(descriptor.url, start, end, descriptor)) throw error;
            throw new PreparedOriginDemandFailed('Prepared HLS ordinary fetch failed', { cause: error });
          }
        };
        let data: ArrayBuffer;
        const tryPreparedRanges = !ranged && !descriptor.isInitializationSegment
          && isQualifiedPreparedOriginRangeUrl(descriptor.url, start, end, {
            isInitializationSegment: descriptor.isInitializationSegment,
          });
        if (tryPreparedRanges) {
          try {
            data = await fetchPreparedOriginByRanges(descriptor.url, controller.signal, fetchOrigin);
            if (controller.signal.aborted || generation !== this.generation) {
              throw new Error('Stale or incomplete HLS demand');
            }
          } catch (error) {
            if (isPreparedOriginRangeAbortError(error) || controller.signal.aborted || generation !== this.generation) {
              throw error instanceof Error ? error : new DOMException('Demand request cancelled', 'AbortError');
            }
            if (isPreparedOriginRangeAuthError(error)) throw error;
            if (isPreparedOriginRangeUnsupportedError(error)) {
              notePreparedOriginRangeUnsupported(descriptor.url);
              // Exactly one ordinary fallback on the same prepared URL.
            } else {
              throw error;
            }
            data = await fetchOrdinary();
          }
        } else {
          data = await fetchOrdinary();
        }
        const segment: CachedHlsSegment = { ...descriptor, data, cachedAtMs: Date.now(), acquiredVia: 'origin' };
        this.put(segment);
        this.originObserver?.(segment);
        return data;
      })().finally(() => { clearTimeout(timer); if (this.demandJobs.get(key)?.controller === controller) this.demandJobs.delete(key); });
      job = { controller, promise, subscribers: 0 }; this.demandJobs.set(key, job);
    }
    options.onPending();
    job.subscribers++;
    return new Promise((resolve, reject) => {
      let finished = false;
      const abort = () => { if (finished) return; cleanup(); reject(new DOMException('Demand request cancelled', 'AbortError')); };
      const cleanup = () => {
        if (finished) return; finished = true;
        options.signal.removeEventListener('abort', abort);
        if (--job!.subscribers === 0) job!.controller.abort();
      };
      options.signal.addEventListener('abort', abort, { once: true });
      job!.promise.then(value => { if (finished) return; if (options.signal.aborted) { abort(); return; } cleanup(); resolve(value?.slice(0) ?? null); }, error => { if (finished) return; cleanup(); reject(error); });
    });
  }


  constructor(options: HlsSegmentStoreOptions = {}) {
    this.retentionSeconds = Math.max(30, options.retentionSeconds ?? 30);
    this.maxBytes = Math.max(8 * 1024 * 1024, options.maxBytes ?? 128 * 1024 * 1024);
  }

  put(segment: CachedHlsSegment): void {
    const previous = this.entries.get(segment.key);
    if (previous) this.totalBytes -= previous.data.byteLength;
    const stored = { ...segment, data: copyArrayBuffer(segment.data) };
    this.entries.set(segment.key, stored);
    this.totalBytes += stored.data.byteLength;
    this.evict();
  }

  get(key: string): CachedHlsSegment | null {
    const segment = this.entries.get(key);
    return segment ? { ...segment, data: copyArrayBuffer(segment.data) } : null;
  }

  clear(options: { keepRecipes?: boolean } = {}): void {
    this.generation++;
    for (const job of this.demandJobs.values()) job.controller.abort();
    this.demandJobs.clear();
    if (!options.keepRecipes) {
      this.known.clear();
      this.playlists.clear();
      this.originResources.clear();
      this.originPlaylists.clear();
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  private evict(): void {
    const ordered = [...this.entries.values()].sort(
      (left, right) => left.mediaStartSeconds - right.mediaStartSeconds || left.cachedAtMs - right.cachedAtMs,
    );
    const newestEnd = ordered.reduce(
      (latest, segment) => Math.max(latest, segment.mediaStartSeconds + segment.mediaDurationSeconds),
      0,
    );
    const cutoff = newestEnd - this.retentionSeconds;

    for (const segment of ordered) {
      if (segment.isInitializationSegment) continue;
      const segmentEnd = segment.mediaStartSeconds + segment.mediaDurationSeconds;
      if (segmentEnd >= cutoff) break;
      this.entries.delete(segment.key);
      this.totalBytes -= segment.data.byteLength;
    }

    // The memory cap takes precedence even for high-bitrate advancing media.
    if (this.totalBytes > this.maxBytes) {
      for (const segment of [...ordered.filter(item => !item.isInitializationSegment), ...ordered.filter(item => item.isInitializationSegment)]) {
        if (this.totalBytes <= this.maxBytes) break;
        if (!this.entries.delete(segment.key)) continue;
        this.totalBytes -= segment.data.byteLength;
      }
    }
  }
}

type PlaylistLoaderConstructor = new (config: HlsConfig) => Loader<PlaylistLoaderContext>;

/** Decode the bounded playlist envelope shared by the native and web clients. */
function decodePeerPlaylist(bytes: ArrayBuffer): { url: string; text: string } | undefined {
  if (bytes.byteLength > MAX_PLAYLIST_BYTES) return;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value.url === 'string' && typeof value.text === 'string' &&
        isHttpPlaylistUrl(value.url) && shareablePlaylist(value.text, value.url) &&
        !/^\s*#EXT-X-(?:(?:SESSION-)?KEY|CONTENT-STEERING):/m.test(value.text)) return value;
  } catch {
    // A malformed envelope is a cache miss.
  }
}

export async function requestPeerHlsPlaylist(transport: HlsPeerTransport, url: string, signal: AbortSignal, recover = false) {
  const request = { url, key: createHlsPlaylistKey(url) };
  const bytes = recover
    ? await recoverPeerSegment(transport, request, signal)
    : await transport.requestSegment(request, signal).catch(() => undefined);
  if (signal.aborted || !bytes) return;
  return decodePeerPlaylist(bytes);
}

/** Prefer peer playlists and publish both peer and origin responses for onward serving. */
export const createPublishingHlsPlaylistLoader = (
  OriginLoader: PlaylistLoaderConstructor,
  store: HlsSegmentStore,
  transport?: HlsPeerTransport,
  canLoadOrigin?: (url: string) => boolean,
): PlaylistLoaderConstructor => class PeerHlsPlaylistLoader implements Loader<PlaylistLoaderContext> {
  context: PlaylistLoaderContext | null = null;
  stats = createStats();
  private controller: AbortController | null = null;
  private origin: Loader<PlaylistLoaderContext> | null;
  private callbacks: LoaderCallbacks<PlaylistLoaderContext> | null = null;

  constructor(config: HlsConfig) {
    this.origin = new OriginLoader(config);
  }

  abort(): void {
    if (this.stats.aborted) return;
    this.stats.aborted = true;
    const callbacks = this.callbacks;
    const context = this.context;
    this.destroy();
    if (context) callbacks?.onAbort?.(this.stats, context, null);
  }

  destroy(): void {
    this.controller?.abort();
    this.controller = null;
    const origin = this.origin;
    this.origin = null;
    this.context = null;
    this.callbacks = null;
    origin?.destroy();
  }

  load(context: PlaylistLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<PlaylistLoaderContext>): void {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.context = context;
    this.callbacks = callbacks;
    Object.assign(this.stats, createStats());
    const peers = !context.deliveryDirectives ? transport : undefined;
    const acceptPeer = (response: { url: string; text: string }) => {
      store.rememberPlaylist(context.url, response.url, response.text);
      this.stats.loaded = new TextEncoder().encode(response.text).byteLength;
      this.stats.total = this.stats.loaded;
      this.stats.loading.first = this.stats.loading.start;
      this.stats.loading.end = performance.now();
      callbacks.onSuccess({ url: response.url, data: response.text, code: 200 }, this.stats, context, null);
    };
    const recover = (fail: () => void) => {
      if (!peers || controller.signal.aborted) { fail(); return; }
      void requestPeerHlsPlaylist(peers, context.url, controller.signal, true).then(playlist => {
        if (controller.signal.aborted) return;
        if (playlist) acceptPeer(playlist);
        else fail();
      });
    };
    const loadOrigin = () => {
      if (controller.signal.aborted) return;
      if (canLoadOrigin && !canLoadOrigin(context.url)) {
        callbacks.onError({ code: 0, text: 'Peer-only playlist unavailable' }, context, null, this.stats);
        return;
      }
      this.origin?.load(context, config, {
        ...callbacks,
        onError: (...args) => recover(() => callbacks.onError(...args)),
        onTimeout: (...args) => recover(() => callbacks.onTimeout(...args)),
        onSuccess: (response, stats, loadedContext, networkDetails) => {
          if (controller.signal.aborted) return;
          Object.assign(this.stats, stats);
          if (!stats.aborted && typeof response.data === 'string') {
            const finalUrl = response.url || loadedContext.url;
            store.markOriginPlaylist(loadedContext.url, finalUrl, response.data);
            if (!loadedContext.deliveryDirectives) store.rememberPlaylist(loadedContext.url, finalUrl, response.data);
          }
          callbacks.onSuccess(response, this.stats, loadedContext, networkDetails);
        },
      });
    };
    if (!peers) { loadOrigin(); return; }
    const cached = store.getPlaylist(createHlsPlaylistKey(context.url));
    const cachedPlaylist = cached ? decodePeerPlaylist(cached) : undefined;
    if (cachedPlaylist) { acceptPeer(cachedPlaylist); return; }
    void requestPeerHlsPlaylist(peers, context.url, controller.signal).then(playlist => {
      if (controller.signal.aborted) return;
      if (playlist) acceptPeer(playlist);
      else loadOrigin();
    });
  }
};

type LoaderConstructor = new (config: HlsConfig) => Loader<FragmentLoaderContext>;

export interface CreatePeerHlsLoaderOptions {
  mode: HlsPeerMode;
  transport: HlsPeerTransport;
  store: HlsSegmentStore;
  originLoader: LoaderConstructor;
  onTransportChange?: (transport: 'origin' | 'peer') => void;
  canLoadOrigin?: (url: string) => boolean;
  onSegmentAcquired?: (segment: CachedHlsSegment, via: 'origin' | 'peer') => void;
}

const createStats = (): LoaderStats => {
  const now = performance.now();
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: now, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
};

/**
 * Seed mode wraps hls.js' normal HTTP fragment loader and publishes a rolling
 * cache. Peer mode prefers another web peer, caches the received fragment for
 * onward distribution, and transparently falls back to the origin loader.
 * Playlist loading is handled separately. Encryption keys use the origin loader.
 */
export const createPeerHlsFragmentLoader = ({
  mode,
  transport,
  store,
  originLoader,
  onTransportChange,
  canLoadOrigin,
  onSegmentAcquired,
}: CreatePeerHlsLoaderOptions): LoaderConstructor => class PeerHlsFragmentLoader
implements Loader<FragmentLoaderContext> {
  context: FragmentLoaderContext | null = null;
  stats: LoaderStats = createStats();
  private origin: Loader<FragmentLoaderContext> | null;
  private abortController: AbortController | null = null;
  private callbacks: LoaderCallbacks<FragmentLoaderContext> | null = null;
  private timeoutId: number | null = null;

  constructor(config: HlsConfig) {
    this.origin = new originLoader(config);
  }

  load(
    context: FragmentLoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<FragmentLoaderContext>,
  ): void {
    this.context = context;
    this.callbacks = callbacks;
    // hls.js keeps this object on frag.stats before calling load().
    Object.assign(this.stats, createStats());

    const request = createHlsSegmentRequest(context);
    const acceptPeerData = (data: ArrayBuffer, via: 'origin' | 'peer' = 'peer', publish = true) => {
      this.stats.loading.first = this.stats.loading.start;
      this.stats.loading.end = performance.now();
      this.stats.loaded = data.byteLength;
      this.stats.total = data.byteLength;
      this.stats.chunkCount = 1;
      const segment: CachedHlsSegment = {
        ...request,
        data,
        mediaStartSeconds: context.frag.start,
        mediaDurationSeconds: context.frag.duration,
        cachedAtMs: Date.now(),
        isInitializationSegment: context.frag.sn === 'initSegment',
        acquiredVia: via,
      };
      if (publish) {
        store.put(segment);
        void transport.publishSegment?.(segment);
        onSegmentAcquired?.(segment, via);
      }
      p2pLog('segment:acquired', { via, key: request.key, bytes: data.byteLength });
      onTransportChange?.(via);
      callbacks.onSuccess({ url: context.url, data, code: 200 }, this.stats, context, null);
    };

    const recoverFromOriginFailure = (fail: () => void) => {
      if ((mode === 'seed' && !cooperative) || !transport.recoverSegment) { fail(); return; }
      const controller = new AbortController();
      this.abortController = controller;
      void recoverPeerSegment(transport, request, controller.signal).then(data => {
        if (controller.signal.aborted || !this.origin) return;
        if (data) acceptPeerData(data); else fail();
      });
    };

    const acceptOriginBuffer = (data: ArrayBuffer, successContext: FragmentLoaderContext) => {
      this.stats.loading.first = this.stats.loading.start;
      this.stats.loading.end = performance.now();
      this.stats.loaded = data.byteLength;
      this.stats.total = data.byteLength;
      this.stats.chunkCount = 1;
      onTransportChange?.('origin');
      const originRequest = createHlsSegmentRequest(successContext);
      const segment: CachedHlsSegment = {
        ...originRequest,
        data,
        mediaStartSeconds: successContext.frag.start,
        mediaDurationSeconds: successContext.frag.duration,
        cachedAtMs: Date.now(),
        isInitializationSegment: successContext.frag.sn === 'initSegment',
        acquiredVia: 'origin',
      };
      store.put(segment);
      onSegmentAcquired?.(segment, 'origin');
      p2pLog('segment:origin-success', {
        key: segment.key,
        bytes: segment.data.byteLength,
        start: segment.mediaStartSeconds,
        duration: segment.mediaDurationSeconds,
        init: segment.isInitializationSegment,
      });
      void transport.publishSegment?.(segment);
      callbacks.onSuccess({ url: successContext.url, data, code: 200 }, this.stats, successContext, null);
    };

    const protectedSegment = () => isPreparedOriginPackageSegment(context.url, context.rangeStart, context.rangeEnd, {
      isInitializationSegment: context.frag.sn === 'initSegment',
    });
    const reportOriginAuthFailure = (error: PreparedOriginRangeAuthError) => callbacks.onError({
      code: error.status, text: error.message,
    }, context, null, this.stats);
    const loadOrdinaryOrigin = () => {
      if (!this.origin || this.stats.aborted) return;
      this.origin.load(context, config, {
        ...callbacks,
        onError: (...args) => {
          if (protectedSegment() && isPreparedOriginAuthorizationStatus(args[0].code)) callbacks.onError(...args);
          else recoverFromOriginFailure(() => callbacks.onError(...args));
        },
        onTimeout: (...args) => recoverFromOriginFailure(() => callbacks.onTimeout(...args)),
        onSuccess: (response, stats, successContext, networkDetails) => {
          Object.assign(this.stats, stats);
          onTransportChange?.('origin');
          const data = response.data;
          if (data instanceof ArrayBuffer) {
            const originRequest = createHlsSegmentRequest(successContext);
            const segment: CachedHlsSegment = {
              ...originRequest,
              data,
              mediaStartSeconds: successContext.frag.start,
              mediaDurationSeconds: successContext.frag.duration,
              cachedAtMs: Date.now(),
              isInitializationSegment: successContext.frag.sn === 'initSegment',
              acquiredVia: 'origin',
            };
            store.put(segment);
            onSegmentAcquired?.(segment, 'origin');
            p2pLog('segment:origin-success', {
              key: segment.key,
              bytes: segment.data.byteLength,
              start: segment.mediaStartSeconds,
              duration: segment.mediaDurationSeconds,
              init: segment.isInitializationSegment,
            });
            void transport.publishSegment?.(segment);
          }
          callbacks.onSuccess(response, this.stats, successContext, networkDetails);
        },
      });
    };

    const loadRawOrigin = () => {
      if (!this.origin || this.stats.aborted) return;
      if (canLoadOrigin && !canLoadOrigin(context.url)) {
        recoverFromOriginFailure(() => callbacks.onError({ code: 0, text: 'Peer-only fragment unavailable' }, context, null, this.stats));
        return;
      }
      const isInit = context.frag.sn === 'initSegment';
      if (!isInit && isQualifiedPreparedOriginRangeUrl(context.url, context.rangeStart, context.rangeEnd, {
        isInitializationSegment: isInit,
      })) {
        const controller = new AbortController();
        this.abortController = controller;
        const timeout = window.setTimeout(() => {
          if (controller.signal.aborted || this.stats.aborted) return;
          controller.abort();
          callbacks.onTimeout(this.stats, context, null);
        }, Math.min(config.loadPolicy?.maxLoadTimeMs ?? 25_000, 25_000));
        void fetchPreparedOriginByRanges(context.url, controller.signal).then(data => {
          if (controller.signal.aborted || this.stats.aborted || !this.origin) return;
          acceptOriginBuffer(data, context);
        }, (error: unknown) => {
          if (controller.signal.aborted || this.stats.aborted || isPreparedOriginRangeAbortError(error)) return;
          if (isPreparedOriginRangeAuthError(error)) {
            reportOriginAuthFailure(error);
            return;
          }
          if (isPreparedOriginRangeUnsupportedError(error)) {
            notePreparedOriginRangeUnsupported(context.url);
            // Exactly one ordinary fallback; do not start after abort/seek/source switch.
            if (controller.signal.aborted || this.stats.aborted || !this.origin) return;
            loadOrdinaryOrigin();
            return;
          }
          recoverFromOriginFailure(() => callbacks.onError({
            code: 0,
            text: error instanceof Error ? error.message : 'Prepared origin range unavailable',
          }, context, null, this.stats));
        }).finally(() => window.clearTimeout(timeout));
        return;
      }
      loadOrdinaryOrigin();
    };

    const onDemandFailure = (controller: AbortController, error: unknown) => {
      if (controller.signal.aborted || this.stats.aborted) return;
      if (isPreparedOriginRangeAuthError(error)) {
        reportOriginAuthFailure(error);
      } else if (error instanceof PreparedOriginDemandFailed) {
        recoverFromOriginFailure(() => callbacks.onError({ code: 0, text: error.message }, context, null, this.stats));
      } else if (!isPreparedOriginRangeAbortError(error)) {
        loadRawOrigin();
      }
    };
    const ordinal = typeof context.frag.sn === 'number' ? context.frag.sn : -1;
    const cooperative = ordinal >= 0 && transport.requestCooperativeSegment && transport.cooperativeOrigin?.(ordinal) != null;
    const loadFromOrigin = () => {
      if (!cooperative || this.stats.aborted || (canLoadOrigin && !canLoadOrigin(context.url))) {
        loadRawOrigin();
        return;
      }
      const controller = new AbortController();
      this.abortController = controller;
      void Promise.resolve(store.provide(request.key, {
        allowOrigin: true, signal: controller.signal, onPending: () => undefined,
      })).then(data => {
        if (controller.signal.aborted || this.stats.aborted) return;
        if (data) acceptPeerData(data, 'origin', false); else loadRawOrigin();
      }, error => onDemandFailure(controller, error));
    };
    if (store.hasFragmentOrOriginJob(request.key)) {
      const controller = new AbortController();
      this.abortController = controller;
      const cached = store.get(request.key);
      if (cached) {
        // Reusing bytes does not create a new transport acquisition event.
        acceptPeerData(cached.data, cached.acquiredVia ?? 'origin', false);
        return;
      }
      void Promise.resolve(store.provide(request.key, {
        allowOrigin: true, signal: controller.signal, onPending: () => undefined,
      })).then(data => {
        if (controller.signal.aborted || this.stats.aborted) return;
        if (data) acceptPeerData(data, 'origin', false); else loadRawOrigin();
      }, error => onDemandFailure(controller, error));
      return;
    }
    if (mode === 'seed' && !cooperative) {
      loadFromOrigin();
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    // Discovery + one admitted origin fill + active payload each have their
    // own transport deadlines. This final ceiling only catches a broken adapter.
    this.timeoutId = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort(); this.timeoutId = null; loadFromOrigin();
    }, 70_000);
    const pending = cooperative
      ? transport.requestCooperativeSegment!(request, ordinal, controller.signal)
      : transport.requestSegment(request, controller.signal);
    void pending.then((data) => {
      if (controller.signal.aborted) return;
      if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
      // Mark the whole acquisition as transfer time, including time to first byte.
      acceptPeerData(data);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
      p2pLog('segment:origin-fallback', {
        key: request.key,
        reason: error instanceof Error ? error.message : 'Peer segment unavailable',
      });
      loadFromOrigin();
    });
  }

  abort(): void {
    if (this.stats.aborted) return;
    this.stats.aborted = true;
    const callbacks = this.callbacks;
    const context = this.context;
    this.destroy();
    if (context) callbacks?.onAbort?.(this.stats, context, null);
  }

  destroy(): void {
    // hls.js destroys the loader inside onSuccess/onAbort. Cleanup must be
    // silent: calling origin.abort() here re-enters onAbort -> destroy().
    if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
    this.abortController?.abort();
    this.abortController = null;
    const origin = this.origin;
    this.origin = null;
    this.context = null;
    this.callbacks = null;
    origin?.destroy();
  }
};
