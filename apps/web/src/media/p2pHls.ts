import type {
  FragmentLoaderContext,
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderStats,
} from 'hls.js';
import { p2pLog } from './p2pDebug';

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
}

export interface HlsPeerTransport {
  requestSegment(request: HlsSegmentRequest, signal: AbortSignal): Promise<ArrayBuffer>;
  publishSegment?(segment: CachedHlsSegment): void | Promise<void>;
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
  try {
    const parsed = new URL(url, window.location.href);
    // Authentication signatures are intentionally not disclosed to peers and
    // generally differ while still identifying the same media object.
    stableUrl = `${parsed.origin}${parsed.pathname}`;
  } catch {
    stableUrl = url.split(/[?#]/, 1)[0] ?? url;
  }
  return `${stableUrl}|${rangeStart ?? ''}-${rangeEnd ?? ''}`;
};

export const createHlsSegmentRequest = (
  context: Pick<FragmentLoaderContext, 'url' | 'rangeStart' | 'rangeEnd'>,
): HlsSegmentRequest => ({
  url: context.url,
  rangeStart: context.rangeStart,
  rangeEnd: context.rangeEnd,
  key: createHlsSegmentKey(context),
});

export class HlsSegmentStore {
  private readonly retentionSeconds: number;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, CachedHlsSegment>();
  private totalBytes = 0;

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

  clear(): void {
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

    // A valid advancing media timeline always wins over the byte safety valve:
    // the latest 30 seconds must remain available. The cap only protects us
    // from malformed init/segment metadata where every timestamp is zero.
    if (newestEnd <= 0 && this.totalBytes > this.maxBytes) {
      for (const segment of ordered) {
        if (this.totalBytes <= this.maxBytes) break;
        if (segment.isInitializationSegment) continue;
        if (!this.entries.delete(segment.key)) continue;
        this.totalBytes -= segment.data.byteLength;
      }
    }
  }
}

type LoaderConstructor = new (config: HlsConfig) => Loader<FragmentLoaderContext>;

export interface CreatePeerHlsLoaderOptions {
  mode: HlsPeerMode;
  transport: HlsPeerTransport;
  store: HlsSegmentStore;
  originLoader: LoaderConstructor;
  onTransportChange?: (transport: 'origin' | 'peer') => void;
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
 * Playlists and encryption keys still use the normal hls.js loaders because
 * this class is configured as `fLoader` only.
 */
export const createPeerHlsFragmentLoader = ({
  mode,
  transport,
  store,
  originLoader,
  onTransportChange,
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
    this.stats = createStats();

    const loadFromOrigin = () => {
      if (!this.origin || this.stats.aborted) return;
      this.origin.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, successContext, networkDetails) => {
          onTransportChange?.('origin');
          const data = response.data;
          if (data instanceof ArrayBuffer) {
            const request = createHlsSegmentRequest(successContext);
            const segment: CachedHlsSegment = {
              ...request,
              data,
              mediaStartSeconds: successContext.frag.start,
              mediaDurationSeconds: successContext.frag.duration,
              cachedAtMs: Date.now(),
              isInitializationSegment: successContext.frag.sn === 'initSegment',
            };
            store.put(segment);
            p2pLog('segment:origin-success', {
              key: segment.key,
              bytes: segment.data.byteLength,
              start: segment.mediaStartSeconds,
              duration: segment.mediaDurationSeconds,
              init: segment.isInitializationSegment,
            });
            void transport.publishSegment?.(segment);
          }
          callbacks.onSuccess(response, stats, successContext, networkDetails);
        },
      });
    };

    if (mode === 'seed') {
      loadFromOrigin();
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    const request = createHlsSegmentRequest(context);
    const timeoutMs = Math.max(1, config.loadPolicy.maxLoadTimeMs || config.timeout);
    this.timeoutId = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      this.timeoutId = null;
      callbacks.onTimeout(this.stats, context, null);
    }, timeoutMs);
    void transport.requestSegment(request, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
      const end = performance.now();
      this.stats.loading.first = end;
      this.stats.loading.end = end;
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
      };
      store.put(segment);
      void transport.publishSegment?.(segment);
      p2pLog('segment:peer-success', { key: request.key, bytes: data.byteLength });
      onTransportChange?.('peer');
      callbacks.onSuccess({ url: context.url, data, code: 200 }, this.stats, context, null);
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
    if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
    this.abortController?.abort();
    this.abortController = null;
    this.origin?.abort();
    if (!this.stats.aborted) {
      this.stats.aborted = true;
      if (this.context) this.callbacks?.onAbort?.(this.stats, this.context, null);
    }
  }

  destroy(): void {
    this.abort();
    this.origin?.destroy();
    this.origin = null;
    this.context = null;
    this.callbacks = null;
  }
};
