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
import { readPreparedOriginOrdinals } from './preparedAuthoritativeOrdinals';
import {
  configurePreparedOriginRangePlaylist,
  getConfiguredPreparedOriginRangePlaylist,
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
import {
  isPreparedParitySuspensionMissReason,
  preparedSplitBlocksLocalDirect,
  resolvePreparedSplitFlagMatrix,
  type PreparedOrdinalBlockSize,
} from './preparedOrdinalOwnership';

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
  /**
   * Authoritative HLS media ordinal from locally accepted Hls.js `Fragment.sn`
   * at recipe register time. Never derived from filenames or peer wire keys.
   */
  mediaOrdinal?: number;
  acquiredVia?: 'origin' | 'peer';
}

/** Trusted recipe fields used for prepared parity provider admission. */
export type HlsRegisteredRecipe = Omit<CachedHlsSegment, 'data' | 'cachedAtMs'>;

/** Normalize Hls.js fragment sequence metadata into a non-negative media ordinal. */
export function trustedHlsMediaOrdinal(sn: unknown): number | undefined {
  return typeof sn === 'number' && Number.isSafeInteger(sn) && sn >= 0 ? sn : undefined;
}

export type PreparedParityOriginDenyReason =
  | 'missing-recipe'
  | 'unknown-ordinal'
  | 'remote-owner'
  | 'redirected-recipe';

/**
 * Peer `allowOrigin` gate for prepared media while mutually ready Direct parity
 * is active. Cache replies stay allowed; origin only when local owns the recipe's
 * trusted `Fragment.sn`. Playlist/init and non-prepared keys keep baseline.
 */
export function admitPreparedParityOrigin(args: {
  key: string;
  requestedAllowOrigin: boolean;
  /** Mutually ready two-peer Direct parity for the current prepared epoch. */
  parityActive: boolean;
  recipe: HlsRegisteredRecipe | null;
  /** Local ownership for the exact trusted ordinal + recipe URL (never filename). */
  isLocalOwner: (ordinal: number, recipeUrl: string) => boolean;
}): { allowOrigin: boolean; reason?: PreparedParityOriginDenyReason } {
  if (!args.requestedAllowOrigin) return { allowOrigin: false };
  if (!args.parityActive) return { allowOrigin: true };
  if (args.key.endsWith('|hls-playlist-v1')) return { allowOrigin: true };

  const recipe = args.recipe;
  if (!recipe) return { allowOrigin: false, reason: 'missing-recipe' };
  if (recipe.isInitializationSegment) return { allowOrigin: true };
  if (!isPreparedOriginPackageSegment(recipe.url)) return { allowOrigin: true };
  if (createHlsSegmentKey(recipe) !== args.key) {
    return { allowOrigin: false, reason: 'redirected-recipe' };
  }

  const ordinal = trustedHlsMediaOrdinal(recipe.mediaOrdinal);
  if (ordinal == null) return { allowOrigin: false, reason: 'unknown-ordinal' };
  if (!args.isLocalOwner(ordinal, recipe.url)) {
    return { allowOrigin: false, reason: 'remote-owner' };
  }
  return { allowOrigin: true };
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

export type HlsCooperativeSegmentOptions = {
  /** Cache sweep only — never admit remote allowOrigin. */
  cacheOnly?: boolean;
  /**
   * Skip the initial cache-only RTC probe and go straight to the designated
   * remote owner's allowOrigin fill (prepared due-tail skip-probe / post-miss).
   */
  skipCache?: boolean;
};

export interface HlsPeerTransport {
  cooperativeOrigin?(ordinal: number, requestUrl?: string): 'local' | 'remote' | null;
  requestCooperativeSegment?(
    request: HlsSegmentRequest,
    ordinal: number,
    signal: AbortSignal,
    options?: HlsCooperativeSegmentOptions,
  ): Promise<ArrayBuffer>;
  requestCachedSegment?(request: HlsSegmentRequest, signal: AbortSignal): Promise<ArrayBuffer>;
  requestSegment(request: HlsSegmentRequest, signal: AbortSignal, onPending?: () => void): Promise<ArrayBuffer>;
  recoverSegment?(request: HlsSegmentRequest, signal: AbortSignal): Promise<ArrayBuffer>;
  publishSegment?(segment: CachedHlsSegment): void | Promise<void>;
  /** Prepared ordinal-split: both peers verify/register same-package recipes. */
  wantsPreparedRecipeVerification?(): boolean;
  /** After authenticated manifest validation + register for the prepared epoch. */
  notifyPreparedRecipesReady?(): void;
  /**
   * Stable prepared sole owner is the only direct peer. Callers that would
   * immediately escalate to that owner's allowOrigin fill can skip a redundant
   * short cache-only RTC probe (owner serve already peeks cache first).
   */
  hasDirectSolePreparedOwner?(): boolean;
  /**
   * Read-only: relevant negotiated movie peer's DC is above low-water
   * (same predicate as PeerSegmentTransport.waitForOutboundBudget).
   */
  isMovieOutboundCongested?(): boolean;
  /**
   * Mutual prepared ordinal-split plan is live (exact-epoch ready peers +
   * two-slot roster). Arms earliest-hole tip admission for balanced bare/block
   * modes without requiring fixedSeedSharedPrefetch. Classic sole-seed
   * cooperative alone must stay false so default tip admission stays off.
   */
  isMutualPreparedSplitReady?(): boolean;
  /**
   * Live mutual ready-epoch contiguous block size (`6` / `12`), or null when
   * not mutual-ready / not a block epoch. Short-block idle-slot warm uses `6`
   * only; fixed/12/bare/legacy stay off this limb.
   */
  mutualPreparedBlockSize?(): PreparedOrdinalBlockSize | null;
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
  /** Test clock for prepared-owner waitlist expiry (`performance.now` units). */
  nowMs?: () => number;
  /**
   * Sticky fixed-seed sole-CDN path: keep dual active origin capacity, never
   * abort an in-flight useful body for an earlier ordinal, and let waitlist
   * priority decide which queued exact keys start next. Shared forward prefetch
   * targets only the earliest missing key plus one successor.
   */
  fixedSeedSharedPrefetch?: boolean;
}

/** Prepared-owner exact-key HTTP concurrency (active fills). */
export const PREPARED_OWNER_MAX_ACTIVE_ORIGIN_KEYS = 2;
/**
 * While a remote peer has an admitted-fill deadline, keep a single HTTP flight.
 * Under capped half-duplex sole-CDN ownership, a second local warm/due-tail CDN
 * shares the shaped NIC with the guest tip download + DataChannel TX and is what
 * stretched 66041 ordinal 345 (~2.9s) while host CDN ran 351–355.
 * Fixed-seed shared prefetch (`fixedSeedSharedPrefetch`) keeps dual capacity
 * instead — fairness thrash from capacity=1 active-preempt cut service rate.
 */
export const PREPARED_OWNER_PEER_FILL_ACTIVE_ORIGIN_KEYS = 1;
/** Prepared-owner exact-key waitlist when active capacity is full. */
export const PREPARED_OWNER_MAX_WAITING_ORIGIN_KEYS = 2;

type HlsDemandJob = {
  key: string;
  controller: AbortController;
  promise: Promise<ArrayBuffer | null>;
  subscribers: number;
  /** Exact waiter deadline for waitlist ordering; absent means not waitlist-eligible alone. */
  deadlineAt: number | null;
  preferLocal: boolean;
  /** Trusted recipe media ordinal when known; drives earliest-missing promotion. */
  mediaOrdinal: number | null;
  started: boolean;
  /** Begin the 25s HTTP flight (no-op once started or cancelled before start). */
  startHttp: () => void;
  /** Reject a waitlisted job that never started HTTP. */
  cancelBeforeStart: (error: Error) => void;
};

type PreparedOwnerDemandRank = {
  mediaOrdinal: number | null;
  deadlineAt: number | null;
  preferLocal: boolean;
};

/**
 * Prepared-owner waitlist / promotion order: earliest trusted media ordinal first
 * (contiguous MSE hole), then earliest waiter deadline, then local decoder urgency.
 * Missing ordinals sort after finite ones so unknown work cannot starve a known hole;
 * when both lack ordinals, deadline+local still decide (legacy recipes).
 */
export function comparePreparedOwnerDemandPriority(
  a: PreparedOwnerDemandRank,
  b: PreparedOwnerDemandRank,
): number {
  const aHas = a.mediaOrdinal != null && Number.isFinite(a.mediaOrdinal);
  const bHas = b.mediaOrdinal != null && Number.isFinite(b.mediaOrdinal);
  if (aHas && bHas && a.mediaOrdinal !== b.mediaOrdinal) {
    return (a.mediaOrdinal as number) - (b.mediaOrdinal as number);
  }
  if (aHas !== bHas) return aHas ? -1 : 1;
  const da = a.deadlineAt ?? Number.POSITIVE_INFINITY;
  const db = b.deadlineAt ?? Number.POSITIVE_INFINITY;
  if (da !== db) return da - db;
  if (a.preferLocal !== b.preferLocal) return a.preferLocal ? -1 : 1;
  return 0;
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
  private readonly nowMs: () => number;
  /** Sticky fixed-seed: dual origin + waitlist priority; no active-body preempt. */
  private fixedSeedSharedPrefetch = false;
  private readonly entries = new Map<string, CachedHlsSegment>();
  private totalBytes = 0;
  private readonly playlists = new Map<string, { data: ArrayBuffer; expiresAt: number; variants: string[] }>();
  private readonly originResources = new Set<string>();
  private readonly originPlaylists = new Set<string>();
  private preparedOriginOrdinals: ReadonlyMap<string, number> = new Map();
  private retainPreparedOrdinals = false;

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
    if (this.retainPreparedOrdinals && requestUrl === getConfiguredPreparedOriginRangePlaylist()) {
      this.preparedOriginOrdinals = (finalUrl === requestUrl ? readPreparedOriginOrdinals(text, finalUrl) : null) ?? new Map();
    }
    if (this.originPlaylists.size > 64) this.originPlaylists.delete(this.originPlaylists.values().next().value!);
  }

  hasVerifiedOriginPlaylist(url: string): boolean { return this.originPlaylists.has(url); }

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
  /** Exact keys with origin HTTP in flight. */
  private readonly activeDemandJobs = new Map<string, HlsDemandJob>();
  /** Exact keys admitted but not yet started (deadline-ordered promotion). */
  private readonly waitingDemandJobs = new Map<string, HlsDemandJob>();
  /** Shared peer/cache acquisitions (prefetch + fLoader); never starts HTTP. */
  private readonly peerJobs = new Map<string, { controller: AbortController; promise: Promise<ArrayBuffer>; subscribers: number }>();
  /**
   * Exact-key waiters racing an unresolved provide/peer join against a later
   * matching `put` (78020: joinProvide stuck while readyTip=1 from the other
   * acquisition family). Generation-scoped; unregister on every settle.
   */
  private readonly cacheReadyWaiters = new Map<string, Set<{
    generation: number;
    onReady: (data: ArrayBuffer) => void;
  }>>();
  private generation = 0;
  private originObserver: ((segment: CachedHlsSegment) => void) | null = null;

  observeOriginAcquisitions(listener: (segment: CachedHlsSegment) => void): () => void {
    this.originObserver = listener;
    return () => { if (this.originObserver === listener) this.originObserver = null; };
  }

  hasFragmentOrOriginJob(key: string): boolean {
    return this.entries.has(key)
      || this.activeDemandJobs.has(key)
      || this.waitingDemandJobs.has(key)
      || this.peerJobs.has(key);
  }

  /** Distinct exact keys with admitted origin HTTP active or waitlisted. */
  admittedOriginExactKeyCount(): number {
    return this.activeDemandJobs.size + this.waitingDemandJobs.size;
  }

  /**
   * True while any active/waitlisted demand carries a remote peer admitted-fill
   * deadline. Short-block beyond-45 idle-slot warm yields to this pressure so
   * speculative local CDN cannot stack on an admitted owner fill.
   */
  hasPendingAdmittedOwnerFill(): boolean {
    return this.hasRemoteOwnerDeadlineDemand();
  }

  /** Exact keys waitlisted for prepared-owner origin (tests / diagnostics). */
  waitingOriginExactKeyCount(): number {
    return this.waitingDemandJobs.size;
  }

  hasPeerJob(key: string): boolean {
    return this.peerJobs.has(key);
  }

  /**
   * Single-flight peer acquisition per key. Join an in-flight job when present;
   * otherwise run `fetchPeer` under a shared AbortController. Never starts origin HTTP.
   * Joiners also race a keyed cache-ready notification so a later matching `put`
   * (e.g. parallel provide) can complete them without waiting on the peer body.
   */
  acquirePeer(
    key: string,
    signal: AbortSignal,
    fetchPeer: (signal: AbortSignal) => Promise<ArrayBuffer>,
  ): Promise<ArrayBuffer> {
    const cached = this.get(key);
    if (cached) return Promise.resolve(cached.data);
    if (signal.aborted) return Promise.reject(new DOMException('Peer acquisition aborted', 'AbortError'));
    const generation = this.generation;
    let job = this.peerJobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const promise = new Promise<ArrayBuffer>((resolve) => {
        resolve(fetchPeer(controller.signal));
      }).finally(() => {
        if (this.peerJobs.get(key)?.controller === controller) this.peerJobs.delete(key);
      });
      job = { controller, promise, subscribers: 0 };
      this.peerJobs.set(key, job);
    }
    const current = job;
    current.subscribers++;
    return new Promise<ArrayBuffer>((resolve, reject) => {
      let finished = false;
      let unregisterCache = () => {};
      const finish = (error: unknown, value?: ArrayBuffer) => {
        if (finished) return;
        finished = true;
        unregisterCache();
        signal.removeEventListener('abort', onAbort);
        current.subscribers--;
        if (current.subscribers === 0) {
          if (this.peerJobs.get(key) === current) this.peerJobs.delete(key);
          current.controller.abort();
        }
        if (error) reject(error);
        else resolve(value as ArrayBuffer);
      };
      const onAbort = () => finish(new DOMException('Peer acquisition aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
      unregisterCache = this.watchCacheReady(key, generation, (data) => {
        if (signal.aborted) onAbort();
        else finish(null, data);
      });
      // put may have won between the opening miss and waiter registration.
      if (!finished && generation === this.generation) {
        const ready = this.get(key);
        if (ready) {
          finish(null, ready.data);
          return;
        }
      }
      current.promise.then(
        value => { if (signal.aborted) onAbort(); else finish(null, value.slice(0)); },
        error => finish(error),
      );
    });
  }

  /**
   * Bind the authenticated prepared index.m3u8 URL for optional Range origin fills.
   * Pass null to clear; changing the URL resets the prior binding.
   */
  configurePreparedOriginRanges(playlistUrl: string | null, retainPreparedOrdinals = false): void {
    const previous = getConfiguredPreparedOriginRangePlaylist();
    this.retainPreparedOrdinals = retainPreparedOrdinals;
    configurePreparedOriginRangePlaylist(playlistUrl);
    if (!retainPreparedOrdinals || previous !== getConfiguredPreparedOriginRangePlaylist()) this.preparedOriginOrdinals = new Map();
  }

  /** Only descriptors discovered in this source's own playlist may trigger HTTP. */
  register(segment: Omit<CachedHlsSegment, 'data' | 'cachedAtMs'>) {
    if (segment.key !== createHlsSegmentKey(segment) || !/^https?:\/\//i.test(segment.url)) return;
    const mediaOrdinal = trustedHlsMediaOrdinal(segment.mediaOrdinal);
    const next: HlsRegisteredRecipe = { ...segment };
    if (mediaOrdinal != null) next.mediaOrdinal = mediaOrdinal;
    else delete next.mediaOrdinal;
    this.known.delete(segment.key); this.known.set(segment.key, next);
    while (this.known.size > 8192) this.known.delete(this.known.keys().next().value!);
  }

  hasPreparedOriginOrdinals(): boolean {
    return this.preparedOriginOrdinals.size > 0;
  }

  /** A loaded recipe cannot supply origin ownership if playback and authenticated VOD order disagree. */
  lookupVerifiedPreparedRecipe(key: string): HlsRegisteredRecipe | null {
    const recipe = this.lookupRegisteredRecipe(key);
    if (!recipe || recipe.isInitializationSegment) return recipe;
    if (!isPreparedOriginPackageSegment(recipe.url)) return null;
    const authoritative = this.preparedOriginOrdinals.get(recipe.url);
    if (authoritative == null || recipe.mediaOrdinal !== authoritative) {
      delete recipe.mediaOrdinal;
    }
    return recipe;
  }

  /** Source-generation-bound recipe lookup (never parses peer keys or filenames). */
  lookupRegisteredRecipe(key: string): HlsRegisteredRecipe | null {
    const recipe = this.known.get(key);
    return recipe ? { ...recipe } : null;
  }

  provide(key: string, options: SegmentProviderOptions, fetchOrigin: typeof fetch = globalThis.fetch): ArrayBuffer | null | Promise<ArrayBuffer | null> {
    const playlist = this.getPlaylist(key);
    if (playlist) return playlist;
    const cached = this.get(key);
    if (cached) return cached.data;
    // Cache-only must never wait on or join an in-flight origin demand.
    if (!options.allowOrigin || options.signal.aborted) return null;
    const descriptor = this.known.get(key);
    if (!descriptor) return null;

    this.pruneExpiredWaitingDemand(this.nowMs());

    let job = this.activeDemandJobs.get(key) ?? this.waitingDemandJobs.get(key);
    if (job) {
      this.noteDemandWaiter(job, options.ownerDemandDeadlineAt, options.ownerDemandLocal === true);
    } else {
      const admittingRemoteDeadline = options.ownerDemandDeadlineAt != null
        && options.ownerDemandLocal !== true;
      const activeCapacity = this.originActiveCapacity({
        includeRemoteDeadlineCandidate: admittingRemoteDeadline,
      });
      let startAsActive = this.activeDemandJobs.size < activeCapacity;
      if (!startAsActive) {
        // Waitlist / preempt only with an exact deadline; never invent one.
        if (options.ownerDemandDeadlineAt == null) return null;
        const candidate: PreparedOwnerDemandRank = {
          mediaOrdinal: trustedHlsMediaOrdinal(descriptor.mediaOrdinal) ?? null,
          deadlineAt: options.ownerDemandDeadlineAt,
          preferLocal: options.ownerDemandLocal === true,
        };
        // Under cap, ahead active fills freeze the DC while the contiguous hole
        // starves — abort in-flight work only for a strictly earlier *known*
        // ordinal (justified MSE-hole tradeoff). Deadline/local alone must not
        // preempt partially loaded useful fills; those waitlist instead.
        // Peer-fill capacity=1 may need multiple later flights cleared.
        // Fixed-seed shared prefetch never preempts an active useful body: keep
        // dual flights and apply ordinal priority only to waiting jobs (88540).
        const candidateOrdinal = candidate.mediaOrdinal;
        const candidateHasOrdinal = candidateOrdinal != null && Number.isFinite(candidateOrdinal);
        if (!this.fixedSeedSharedPrefetch) {
          while (candidateHasOrdinal && this.activeDemandJobs.size >= activeCapacity) {
            let worstActive: HlsDemandJob | null = null;
            for (const active of this.activeDemandJobs.values()) {
              const activeOrdinal = active.mediaOrdinal;
              if (activeOrdinal == null || !Number.isFinite(activeOrdinal)) continue;
              if (activeOrdinal <= (candidateOrdinal as number)) continue;
              if (!worstActive || comparePreparedOwnerDemandPriority(worstActive, active) < 0) {
                worstActive = active;
              }
            }
            if (!worstActive) break;
            const preemptDetails: Record<string, unknown> = { slot: 'active' };
            if (worstActive.mediaOrdinal != null) preemptDetails.droppedOrdinal = worstActive.mediaOrdinal;
            preemptDetails.admittedOrdinal = candidateOrdinal;
            if (activeCapacity === PREPARED_OWNER_PEER_FILL_ACTIVE_ORIGIN_KEYS) {
              preemptDetails.peerFillCapacity = activeCapacity;
            }
            p2pLog('prepared-owner:active-preempt', preemptDetails);
            this.activeDemandJobs.delete(worstActive.key);
            worstActive.controller.abort();
            if (!worstActive.started) {
              worstActive.cancelBeforeStart(new DOMException('Demand request cancelled', 'AbortError'));
            }
          }
        }
        startAsActive = this.activeDemandJobs.size < activeCapacity;
        if (!startAsActive) {
          if (this.waitingDemandJobs.size >= PREPARED_OWNER_MAX_WAITING_ORIGIN_KEYS) {
            let worst: HlsDemandJob | null = null;
            for (const waiting of this.waitingDemandJobs.values()) {
              if (!worst || comparePreparedOwnerDemandPriority(worst, waiting) < 0) worst = waiting;
            }
            // Full waitlist: only displace a strictly worse (later) waiter.
            if (!worst || comparePreparedOwnerDemandPriority(candidate, worst) >= 0) {
              const rejectDetails: Record<string, unknown> = {};
              if (candidate.mediaOrdinal != null) rejectDetails.ordinal = candidate.mediaOrdinal;
              if (worst?.mediaOrdinal != null) rejectDetails.blockedByOrdinal = worst.mediaOrdinal;
              p2pLog('prepared-owner:waitlist-reject', rejectDetails);
              return null;
            }
            this.waitingDemandJobs.delete(worst.key);
            const preemptDetails: Record<string, unknown> = { slot: 'wait' };
            if (worst.mediaOrdinal != null) preemptDetails.droppedOrdinal = worst.mediaOrdinal;
            if (candidate.mediaOrdinal != null) preemptDetails.admittedOrdinal = candidate.mediaOrdinal;
            p2pLog('prepared-owner:waitlist-preempt', preemptDetails);
            worst.cancelBeforeStart(new DOMException('Demand request cancelled', 'AbortError'));
          }
        }
      }
      job = this.createDemandJob(key, descriptor, fetchOrigin);
      this.noteDemandWaiter(job, options.ownerDemandDeadlineAt, options.ownerDemandLocal === true);
      if (startAsActive) {
        this.activeDemandJobs.set(key, job);
        job.startHttp();
      } else {
        this.waitingDemandJobs.set(key, job);
      }
    }

    // Exact-key admitted HTTP active+queued count (distinct origin keys).
    options.onPending(this.admittedOriginExactKeyCount());
    job.subscribers++;
    const current = job;
    const generation = this.generation;
    return new Promise((resolve, reject) => {
      let finished = false;
      let unregisterCache = () => {};
      const abort = () => {
        if (finished) return;
        cleanup();
        reject(new DOMException('Demand request cancelled', 'AbortError'));
      };
      const cleanup = () => {
        if (finished) return;
        finished = true;
        unregisterCache();
        options.signal.removeEventListener('abort', abort);
        if (--current.subscribers === 0) this.releaseDemandJob(current);
      };
      options.signal.addEventListener('abort', abort, { once: true });
      // Race unresolved demand against a later matching put (peer warm / other family).
      unregisterCache = this.watchCacheReady(key, generation, (data) => {
        if (finished) return;
        if (options.signal.aborted) { abort(); return; }
        cleanup();
        resolve(data);
      });
      if (!finished && generation === this.generation) {
        const ready = this.get(key);
        if (ready) {
          cleanup();
          resolve(ready.data);
          return;
        }
      }
      current.promise.then(
        value => {
          if (finished) return;
          if (options.signal.aborted) { abort(); return; }
          cleanup();
          resolve(value?.slice(0) ?? null);
        },
        error => { if (finished) return; cleanup(); reject(error); },
      );
    });
  }

  private createDemandJob(
    key: string,
    descriptor: Omit<CachedHlsSegment, 'data' | 'cachedAtMs'>,
    fetchOrigin: typeof fetch,
  ): HlsDemandJob {
    const controller = new AbortController();
    const generation = this.generation;
    let started = false;
    let settle!: (result: Promise<ArrayBuffer | null>) => void;
    const promise = new Promise<ArrayBuffer | null>((resolve, reject) => {
      settle = (result) => { result.then(resolve, reject); };
    });
    // Prevent unhandled rejection when cancelled before any subscriber attaches.
    promise.catch(() => undefined);

    const job: HlsDemandJob = {
      key,
      controller,
      subscribers: 0,
      deadlineAt: null,
      preferLocal: false,
      mediaOrdinal: trustedHlsMediaOrdinal(descriptor.mediaOrdinal) ?? null,
      started: false,
      promise,
      startHttp: () => undefined,
      cancelBeforeStart: () => undefined,
    };

    const finishJobMaps = () => {
      if (this.activeDemandJobs.get(key) === job) this.activeDemandJobs.delete(key);
      if (this.waitingDemandJobs.get(key) === job) this.waitingDemandJobs.delete(key);
      this.drainWaitingDemand();
    };

    /** Runs until the first real await; ordinary origin fetch is invoked synchronously. */
    const runHttp = async (): Promise<ArrayBuffer | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        timer = setTimeout(() => controller.abort(), 25_000);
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
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        finishJobMaps();
      }
    };

    job.startHttp = () => {
      if (started) return;
      started = true;
      job.started = true;
      // Invoke runHttp here (not behind an already-resolved await gate) so the
      // first ordinary fetchOrigin call happens before provide()/clear() return.
      settle(runHttp());
    };
    job.cancelBeforeStart = (error) => {
      if (started) {
        controller.abort();
        return;
      }
      started = true;
      job.started = true;
      settle(Promise.reject(error));
      finishJobMaps();
    };

    return job;
  }

  private noteDemandWaiter(job: HlsDemandJob, deadlineAt: number | undefined, local: boolean) {
    if (local) job.preferLocal = true;
    if (typeof deadlineAt === 'number' && Number.isFinite(deadlineAt)) {
      if (job.deadlineAt == null || deadlineAt < job.deadlineAt) job.deadlineAt = deadlineAt;
    }
  }

  private releaseDemandJob(job: HlsDemandJob) {
    if (this.activeDemandJobs.get(job.key) === job) {
      this.activeDemandJobs.delete(job.key);
      job.controller.abort();
      if (!job.started) {
        job.cancelBeforeStart(new DOMException('Demand request cancelled', 'AbortError'));
      }
      this.drainWaitingDemand();
      return;
    }
    if (this.waitingDemandJobs.get(job.key) === job) {
      this.waitingDemandJobs.delete(job.key);
      job.cancelBeforeStart(new DOMException('Demand request cancelled', 'AbortError'));
    }
  }

  private pruneExpiredWaitingDemand(now: number): HlsDemandJob[] {
    if (this.waitingDemandJobs.size === 0) return [];
    const expired: HlsDemandJob[] = [];
    for (const [key, job] of [...this.waitingDemandJobs]) {
      if (job.deadlineAt != null && now >= job.deadlineAt) {
        this.waitingDemandJobs.delete(key);
        expired.push(job);
      }
    }
    for (const job of expired) {
      job.cancelBeforeStart(new DOMException('Demand request cancelled', 'AbortError'));
    }
    return expired;
  }

  /** True when any active/waitlisted job is a remote peer admitted-fill (deadline, not local). */
  private hasRemoteOwnerDeadlineDemand(): boolean {
    for (const job of this.activeDemandJobs.values()) {
      if (!job.preferLocal && job.deadlineAt != null) return true;
    }
    for (const job of this.waitingDemandJobs.values()) {
      if (!job.preferLocal && job.deadlineAt != null) return true;
    }
    return false;
  }

  /**
   * Active HTTP concurrency. Peer admitted-fill pressure collapses to one flight so
   * sole-CDN owner RX does not dual-feed against guest DC TX under half-duplex caps.
   * Sticky fixed-seed shared prefetch keeps the bounded dual-origin floor instead.
   */
  private originActiveCapacity(args?: { includeRemoteDeadlineCandidate?: boolean }): number {
    if (this.fixedSeedSharedPrefetch) {
      return PREPARED_OWNER_MAX_ACTIVE_ORIGIN_KEYS;
    }
    if (args?.includeRemoteDeadlineCandidate || this.hasRemoteOwnerDeadlineDemand()) {
      return PREPARED_OWNER_PEER_FILL_ACTIVE_ORIGIN_KEYS;
    }
    return PREPARED_OWNER_MAX_ACTIVE_ORIGIN_KEYS;
  }

  /** Arm/disarm sticky fixed-seed dual-origin shared prefetch (no active-body preempt). */
  setFixedSeedSharedPrefetch(enabled: boolean): void {
    this.fixedSeedSharedPrefetch = enabled === true;
  }

  /** True while sticky fixed-seed shared exact-key forward prefetch is armed. */
  isFixedSeedSharedPrefetch(): boolean {
    return this.fixedSeedSharedPrefetch;
  }

  private drainWaitingDemand() {
    const now = this.nowMs();
    this.pruneExpiredWaitingDemand(now);
    while (
      this.activeDemandJobs.size < this.originActiveCapacity()
      && this.waitingDemandJobs.size > 0
    ) {
      let next: HlsDemandJob | null = null;
      for (const job of this.waitingDemandJobs.values()) {
        if (!next || comparePreparedOwnerDemandPriority(job, next) < 0) next = job;
      }
      if (!next) break;
      this.waitingDemandJobs.delete(next.key);
      this.activeDemandJobs.set(next.key, next);
      next.startHttp();
    }
  }

  constructor(options: HlsSegmentStoreOptions = {}) {
    this.retentionSeconds = Math.max(30, options.retentionSeconds ?? 30);
    this.maxBytes = Math.max(8 * 1024 * 1024, options.maxBytes ?? 128 * 1024 * 1024);
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.fixedSeedSharedPrefetch = options.fixedSeedSharedPrefetch === true;
  }

  put(segment: CachedHlsSegment): void {
    const previous = this.entries.get(segment.key);
    if (previous) this.totalBytes -= previous.data.byteLength;
    const stored = { ...segment, data: copyArrayBuffer(segment.data) };
    this.entries.set(segment.key, stored);
    this.totalBytes += stored.data.byteLength;
    this.evict();
    // Wake exact-key joiners even when their prior peer/provide body is still open.
    this.notifyCacheReady(segment.key, stored.data);
  }

  get(key: string): CachedHlsSegment | null {
    const segment = this.entries.get(key);
    return segment ? { ...segment, data: copyArrayBuffer(segment.data) } : null;
  }

  /**
   * Subscribe to the next matching `put` for `key` while `generation` remains current.
   * Returns an unregister that is safe to call more than once.
   */
  private watchCacheReady(
    key: string,
    generation: number,
    onReady: (data: ArrayBuffer) => void,
  ): () => void {
    if (generation !== this.generation) return () => {};
    let set = this.cacheReadyWaiters.get(key);
    if (!set) {
      set = new Set();
      this.cacheReadyWaiters.set(key, set);
    }
    const waiter = { generation, onReady };
    set.add(waiter);
    return () => {
      const current = this.cacheReadyWaiters.get(key);
      if (!current) return;
      current.delete(waiter);
      if (current.size === 0) this.cacheReadyWaiters.delete(key);
    };
  }

  private notifyCacheReady(key: string, data: ArrayBuffer): void {
    const set = this.cacheReadyWaiters.get(key);
    if (!set?.size) return;
    const waiters = [...set];
    set.clear();
    this.cacheReadyWaiters.delete(key);
    for (const waiter of waiters) {
      if (waiter.generation !== this.generation) continue;
      waiter.onReady(copyArrayBuffer(data));
    }
  }

  clear(options: { keepRecipes?: boolean } = {}): void {
    this.generation++;
    this.cacheReadyWaiters.clear();
    const doomed = [...this.activeDemandJobs.values(), ...this.waitingDemandJobs.values()];
    this.activeDemandJobs.clear();
    this.waitingDemandJobs.clear();
    for (const job of doomed) {
      job.controller.abort();
      if (!job.started) {
        job.cancelBeforeStart(new DOMException('Demand request cancelled', 'AbortError'));
      }
    }
    for (const job of this.peerJobs.values()) job.controller.abort();
    this.peerJobs.clear();
    if (!options.keepRecipes) {
      this.known.clear();
      this.playlists.clear();
      this.originResources.clear();
      this.originPlaylists.clear();
      this.preparedOriginOrdinals = new Map();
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

type PreparedPlaybackReserve = { playheadSeconds: number; bufferedThroughSeconds: number };

/** True when `start`/`duration` is the contiguous next fragment at the buffer tail near the 30s floor. */
export function isNextPreparedFragmentNearReserveFloor(
  reserve: PreparedPlaybackReserve, start: number, duration: number,
): boolean {
  const { playheadSeconds, bufferedThroughSeconds } = reserve;
  const ahead = bufferedThroughSeconds - playheadSeconds;
  return ahead >= 0 && ahead <= 44 && Number.isFinite(start) && Number.isFinite(duration)
    && duration > 0 && Math.abs(start - bufferedThroughSeconds) <= 0.45
    && start + duration > bufferedThroughSeconds;
}

/** Contiguous ahead strictly below this floor arms urgent due-tail / successor owner-fill policy. */
export const PREPARED_URGENT_ORIGIN_FLOOR_AHEAD_SECONDS = 38;

/**
 * Contiguous tip floor (19857/19592 + mutual balanced): while ahead is strictly
 * below this, the exact first missing ordinal at the MSE tip must receive owner
 * admission within {@link FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS}.
 * Shared by fixed-seed sole-CDN and mutual prepared bare/block tip admission.
 */
export const FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS = 45;
/** Bound from tip-hole observation to a coalesced owner admission attempt. */
export const FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS = 5_000;

/**
 * Local fixed-seed / prepared tip-admission CDN demand kinds that share the
 * owner waitlist with peer `allowOrigin` fills. Tip prefers local (decoder
 * contiguous hole); warm is speculative and yields on equal ordinal/deadline.
 */
export type FixedSeedLocalOriginDemandKind = 'tip' | 'warm';

/**
 * Attach the existing tip-admission budget so sole-seed local tip/warm
 * `provide()` can enter the shared origin waitlist instead of snatching both
 * active CDN slots deadline-less or bouncing with `null` when dual-full.
 * Reuses {@link FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS} — no new timeout.
 */
export function fixedSeedLocalOriginDemandProvideOptions(args: {
  signal: AbortSignal;
  kind: FixedSeedLocalOriginDemandKind;
  nowMs?: () => number;
  onPending?: SegmentProviderOptions['onPending'];
}): SegmentProviderOptions {
  const nowMs = args.nowMs ?? (() => performance.now());
  return {
    allowOrigin: true,
    signal: args.signal,
    onPending: args.onPending ?? (() => undefined),
    ownerDemandDeadlineAt: nowMs() + FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS,
    ownerDemandLocal: args.kind === 'tip',
  };
}

/** Prepared rollout gate for FRAG_LOADING successor cache-only P2P prefetch. */
export function isPreparedNextFragmentPrefetchEnabled(): boolean {
  return resolvePreparedSplitFlagMatrix().splitEnabled;
}

/**
 * Arm the contiguous tip-admission timer for fixed-seed shared prefetch and/or
 * mutual prepared bare/block ownership. Classic sole-seed cooperative alone
 * must not arm (would change default CDN tip behavior).
 */
export function shouldArmPreparedContiguousTipAdmission(args: {
  fixedSeedSharedPrefetch: boolean;
  mutualPreparedSplitReady: boolean;
}): boolean {
  return args.fixedSeedSharedPrefetch === true || args.mutualPreparedSplitReady === true;
}

/**
 * Per-tick gate for admitting the earliest MSE tip hole. Paused playback is
 * intentionally allowed (paused cushion + reconnect refill). Seeking, closed
 * URL, in-flight tip job, disarmed timer, or null ownership (reconnect /
 * roster churn before mutual ready returns) skip the tick.
 */
export function shouldAdmitPreparedContiguousTipHole(args: {
  tipAdmissionArmed: boolean;
  seeking: boolean;
  urlOpened: boolean;
  tipAdmissionInFlight: boolean;
  ownership: 'local' | 'remote' | null | undefined;
  /** Playback pause state — retained for callers/tests; never blocks tip. */
  paused?: boolean;
}): boolean {
  void args.paused;
  if (!args.tipAdmissionArmed || args.seeking || !args.urlOpened || args.tipAdmissionInFlight) {
    return false;
  }
  return args.ownership === 'local' || args.ownership === 'remote';
}

/** Contiguous buffered-ahead strictly below the urgent congestion floor (not ≤). */
export function isPreparedReserveBelowUrgentOriginFloor(
  reserve: PreparedPlaybackReserve,
  floorSeconds = PREPARED_URGENT_ORIGIN_FLOOR_AHEAD_SECONDS,
): boolean {
  const ahead = reserve.bufferedThroughSeconds - reserve.playheadSeconds;
  return Number.isFinite(ahead) && ahead >= 0 && ahead < floorSeconds;
}

/** Contiguous ahead seconds when the playhead sits inside a buffered range; otherwise null. */
export function fixedSeedContiguousAheadSeconds(reserve: PreparedPlaybackReserve): number | null {
  const ahead = reserve.bufferedThroughSeconds - reserve.playheadSeconds;
  if (!Number.isFinite(ahead) || ahead < 0) return null;
  return ahead;
}

/**
 * True while prepared tip admission must keep filling the contiguous tip
 * ordinal (ahead strictly below {@link FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS}).
 * Used by fixed-seed sole-CDN and mutual prepared bare/block modes.
 */
export function isFixedSeedContiguousTipAdmissionUrgent(
  reserve: PreparedPlaybackReserve,
  floorSeconds = FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS,
): boolean {
  const ahead = fixedSeedContiguousAheadSeconds(reserve);
  return ahead != null && ahead < floorSeconds;
}

/**
 * Completion-driven tip refill may skip the 1s recovery tick without starving
 * a remote peer under half-duplex caps.
 *
 * Eligible modes: mutual block-6 readiness (`preparedSplit` + demandFill +
 * exact epoch) **or** sticky fixed-seed shared prefetch. Fixed-seed guests
 * otherwise idle up to ~1s between useful remote tip completions while MSE
 * ahead is still sparse (75060: seed 35.6s / guest 26.4s, UDP direct, sole
 * CDN) — block-6 already chained remotes; fixed-seed kept timer pacing only
 * to avoid pre-waitlist CDN races that {@link fixedSeedLocalOriginDemandProvideOptions}
 * closed. Bare / block-12 stay timer-paced.
 *
 * Remote/peer tip completions always chain so receive cadence stays tight.
 * Local CDN tip completions chain only while contiguous reserve still needs
 * refill ({@link isFixedSeedContiguousTipAdmissionUrgent}) and neither an
 * admitted remote owner demand nor queued movie outbound payload is waiting —
 * otherwise eager local chaining saturates DC TX and suppresses the peer's
 * CDN+uplink. No UA / platform / lab gates; ownership, single-in-flight, and
 * wire stay unchanged. Pause startup and seed-departure still rely on the
 * existing admit gates (null ownership / abort → no chain).
 */
export function shouldChainPreparedContiguousTipRefill(args: {
  mutualBlock6Ready: boolean;
  /** Sticky fixed-seed sole-CDN shared prefetch (follower tips are remote). */
  fixedSeedSharedPrefetch?: boolean;
  completedOwnership: 'local' | 'remote';
  /** Contiguous MSE tip still below the tip-admission floor. */
  reserve: PreparedPlaybackReserve | null | undefined;
  /** Admitted remote owner-fill demand already in flight / waitlisted. */
  pendingRemoteDemand: boolean;
  /** Queued outbound movie payload waiting (DC above low-water). */
  movieOutboundCongested: boolean;
}): boolean {
  const completionDriven = args.mutualBlock6Ready === true
    || args.fixedSeedSharedPrefetch === true;
  if (!completionDriven) return false;
  if (args.completedOwnership === 'remote') return true;
  if (args.pendingRemoteDemand || args.movieOutboundCongested) return false;
  if (!args.reserve) return false;
  return isFixedSeedContiguousTipAdmissionUrgent(args.reserve);
}

/**
 * Defer only speculative local fixed-seed `warmFragments` provide while playing
 * with a healthy contiguous reserve (≥ tip floor) and movie-DC egress above
 * low-water. Never gates decoder/fLoader, paused warm, tip admission, remote
 * owner fills, classic non-fixed warm, or offline/legacy ownership paths.
 */
export function shouldDeferLocalFixedSeedWarmProvide(args: {
  playing: boolean;
  fixedSeedSharedPrefetch: boolean;
  ownership: 'local' | 'remote' | null | undefined;
  reserve: PreparedPlaybackReserve | null | undefined;
  movieOutboundCongested: boolean;
}): boolean {
  if (!args.playing || args.fixedSeedSharedPrefetch !== true || args.ownership !== 'local') {
    return false;
  }
  if (!args.movieOutboundCongested || !args.reserve) return false;
  // Healthy = known contiguous ahead at/above tip floor (not tip-urgent).
  return !isFixedSeedContiguousTipAdmissionUrgent(args.reserve);
}

/**
 * Exact first missing media fragment at the contiguous MSE tip while ahead &lt; 45s.
 * Tip-only (no successor): dual warm may still run separately, but the urgent path
 * must not skip the hole for a later ordinal (19857 armed 373+375 before 374;
 * nginx then idled ~71s before 376; balanced block-12 89430 left tip waits with
 * near-zero buffers when this path was fixed-seed-gated). Returns null when not
 * urgent or tip is handled. Ownership-agnostic — callers apply local provide /
 * remote acquirePeer after selection.
 */
export function selectFixedSeedContiguousTipAdmissionFragment(
  fragments: ReadonlyArray<PrefetchFragmentLike>,
  args: {
    playheadSeconds: number;
    /** Contiguous buffered-through when known; defaults to playhead. */
    bufferedThroughSeconds?: number;
    isPresent: (fragment: PreparedPrefetchFragment) => boolean;
  },
): PreparedPrefetchFragment | null {
  const playheadSeconds = args.playheadSeconds;
  if (!Number.isFinite(playheadSeconds)) return null;
  const tip = args.bufferedThroughSeconds != null && Number.isFinite(args.bufferedThroughSeconds)
    ? Math.max(playheadSeconds, args.bufferedThroughSeconds)
    : playheadSeconds;
  if (!isFixedSeedContiguousTipAdmissionUrgent({
    playheadSeconds,
    bufferedThroughSeconds: tip,
  })) {
    return null;
  }
  // When urgent, tip is inside playhead+45 by definition — shared earliest-missing
  // selection cannot return empty solely from tip&gt;horizon (warm-stall class).
  const selected = selectFixedSeedSharedForwardPrefetchFragments(fragments, {
    playheadSeconds,
    bufferedThroughSeconds: tip,
    forwardWindowSeconds: FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS,
    isPresent: args.isPresent,
  });
  return selected[0] ?? null;
}


/**
 * Prepared due-tail with a designated remote owner must escalate to a single
 * allowOrigin owner-fill after cache-only miss/timeout (or when skip-probe is
 * armed) instead of speculative local Direct that can stale-cancel a live body.
 */
export function shouldEscalatePreparedDueTailToRemoteOwnerFill(args: {
  urgent: boolean;
  cooperativeOrigin: 'local' | 'remote' | null | undefined;
}): boolean {
  return args.urgent === true && args.cooperativeOrigin === 'remote';
}

export type PreparedPrefetchFragment = {
  sn: number;
  url: string;
  start: number;
  duration: number;
  rangeStart?: number;
  rangeEnd?: number;
};

type PrefetchFragmentLike = {
  sn?: unknown;
  url?: string;
  start: number;
  duration: number;
  byteRangeStartOffset?: number;
  byteRangeEndOffset?: number;
  /** Continuity counter; when present on both sides must match (same map/discontinuity run). */
  cc?: number;
};

function toPreparedPrefetchFragment(fragment: PrefetchFragmentLike, sn: number): PreparedPrefetchFragment {
  return {
    sn,
    url: fragment.url!,
    start: fragment.start,
    duration: fragment.duration,
    ...(fragment.byteRangeStartOffset != null ? { rangeStart: fragment.byteRangeStartOffset } : {}),
    ...(fragment.byteRangeEndOffset != null ? { rangeEnd: fragment.byteRangeEndOffset } : {}),
  };
}

/**
 * Same-level immediate contiguous media successor after the currently loading numeric SN.
 * Requires SN+1 at the next playlist index with aligned start (no gap) and matching cc/map run.
 */
export function selectExactNextMediaFragment(
  fragments: ReadonlyArray<PrefetchFragmentLike>,
  loadingSn: number,
  playheadSeconds: number,
  forwardWindowSeconds = 45,
): PreparedPrefetchFragment | null {
  if (!Number.isSafeInteger(loadingSn) || loadingSn < 0 || !Number.isFinite(playheadSeconds)) return null;
  if (!(forwardWindowSeconds > 0)) return null;
  let loadingIndex = -1;
  for (let i = 0; i < fragments.length; i++) {
    if (trustedHlsMediaOrdinal(fragments[i]?.sn) === loadingSn) {
      loadingIndex = i;
      break;
    }
  }
  if (loadingIndex < 0) return null;
  const loading = fragments[loadingIndex]!;
  if (!Number.isFinite(loading.start) || !Number.isFinite(loading.duration) || loading.duration <= 0) return null;
  const successor = fragments[loadingIndex + 1];
  if (!successor) return null;
  const sn = trustedHlsMediaOrdinal(successor.sn);
  if (sn == null || sn !== loadingSn + 1 || !successor.url) return null;
  if (!Number.isFinite(successor.start) || !Number.isFinite(successor.duration) || successor.duration <= 0) return null;
  if (Math.abs(successor.start - (loading.start + loading.duration)) > 0.45) return null;
  if (typeof loading.cc === 'number' && typeof successor.cc === 'number' && loading.cc !== successor.cc) return null;
  if (successor.start > playheadSeconds + forwardWindowSeconds) return null;
  return toPreparedPrefetchFragment(successor, sn);
}

/**
 * Sticky fixed-seed shared exact-key forward prefetch: earliest missing media
 * fragment at/after the contiguous buffer tip (presentation timestamps vs real
 * MSE buffer), plus at most one contiguous successor. Local owners warm via
 * `provide()`; remote owners arm allowOrigin through the cooperative peer path
 * so playback joins the same `acquirePeer` key. Never returns more than two
 * fragments; skips already-present keys.
 */
export function selectFixedSeedSharedForwardPrefetchFragments(
  fragments: ReadonlyArray<PrefetchFragmentLike>,
  args: {
    playheadSeconds: number;
    /** Contiguous buffered-through when known; defaults to playhead. */
    bufferedThroughSeconds?: number;
    forwardWindowSeconds?: number;
    isPresent: (fragment: PreparedPrefetchFragment) => boolean;
  },
): PreparedPrefetchFragment[] {
  const playheadSeconds = args.playheadSeconds;
  if (!Number.isFinite(playheadSeconds)) return [];
  const forwardWindowSeconds = args.forwardWindowSeconds ?? 45;
  if (!(forwardWindowSeconds > 0)) return [];
  const tip = args.bufferedThroughSeconds != null && Number.isFinite(args.bufferedThroughSeconds)
    ? Math.max(playheadSeconds, args.bufferedThroughSeconds)
    : playheadSeconds;
  const horizon = playheadSeconds + forwardWindowSeconds;
  let earliest: PreparedPrefetchFragment | null = null;
  for (let i = 0; i < fragments.length; i++) {
    const fragment = fragments[i]!;
    const sn = trustedHlsMediaOrdinal(fragment.sn);
    if (sn == null || !fragment.url) continue;
    if (!Number.isFinite(fragment.start) || !Number.isFinite(fragment.duration) || fragment.duration <= 0) {
      continue;
    }
    if (fragment.start + fragment.duration <= tip + 0.45) continue;
    if (fragment.start > horizon) break;
    const prepared = toPreparedPrefetchFragment(fragment, sn);
    if (args.isPresent(prepared)) continue;
    earliest = prepared;
    break;
  }
  if (!earliest) return [];
  const selected: PreparedPrefetchFragment[] = [earliest];
  const successor = selectExactNextMediaFragment(
    fragments,
    earliest.sn,
    playheadSeconds,
    forwardWindowSeconds,
  );
  if (successor && !args.isPresent(successor)) {
    selected.push(successor);
  }
  return selected;
}

/** Proven ordinary mutual local warm horizon (playhead+1…+45). */
export const SHORT_BLOCK_ORDINARY_WARM_HORIZON_SECONDS = 45;

/**
 * Short-block (`block-v1:6`) only: at most one local-owned **block-head** beyond
 * the proven ordinary ≤45s warm, still inside the prepared forward window (60s).
 *
 * Eligibility: contiguous tip is remote-owned (local origin idle for tip) and
 * ordinary ≤45 warm is not already holding a local CDN slot. Yields to urgent
 * tip, pending admitted owner fill, and movie egress congestion. Never selects
 * remote keys, non-heads, or block-12/bare/fixed-seed paths. Distinct from the
 * rejected tip→+60 dual past-hole warm (ad87e61): ordinary ≤45 stays untouched.
 */
export function selectShortBlockIdleOriginBlockHeadCandidate(
  fragments: ReadonlyArray<PrefetchFragmentLike>,
  args: {
    playheadSeconds: number;
    /** Contiguous buffered-through when known; defaults to playhead. */
    bufferedThroughSeconds?: number;
    /** Ordinary mutual warm horizon; callers keep proven 45. */
    ordinaryWarmHorizonSeconds?: number;
    /** Prepared forward horizon; callers pass forwardBufferSeconds (60). */
    forwardWindowSeconds?: number;
    /** Live mutual block size — only `6` is eligible. */
    blockSize: PreparedOrdinalBlockSize | null | undefined;
    ownershipOf: (ordinal: number) => 'local' | 'remote' | null;
    /** True only for local-owned keys that still need a warm provide. */
    isLocalOwnedMissing: (fragment: PreparedPrefetchFragment) => boolean;
    tipUrgent: boolean;
    pendingAdmittedOwnerFill: boolean;
    movieOutboundCongested: boolean;
    /** Count of ordinary ≤45 local warm candidates already selected this wake. */
    ordinaryLocalWarmCount: number;
  },
): PreparedPrefetchFragment | null {
  if (args.blockSize !== 6) return null;
  if (args.tipUrgent || args.pendingAdmittedOwnerFill || args.movieOutboundCongested) {
    return null;
  }
  // Idle origin slot: ordinary ≤45 must not already occupy local CDN this wake.
  if (!(args.ordinaryLocalWarmCount === 0)) return null;
  const playheadSeconds = args.playheadSeconds;
  if (!Number.isFinite(playheadSeconds)) return null;
  const ordinaryWarmHorizonSeconds = args.ordinaryWarmHorizonSeconds
    ?? SHORT_BLOCK_ORDINARY_WARM_HORIZON_SECONDS;
  const forwardWindowSeconds = args.forwardWindowSeconds ?? 60;
  if (!(ordinaryWarmHorizonSeconds > 0) || !(forwardWindowSeconds > ordinaryWarmHorizonSeconds)) {
    return null;
  }
  const tip = args.bufferedThroughSeconds != null && Number.isFinite(args.bufferedThroughSeconds)
    ? Math.max(playheadSeconds, args.bufferedThroughSeconds)
    : playheadSeconds;
  const ordinaryHorizon = playheadSeconds + ordinaryWarmHorizonSeconds;
  const forwardHorizon = playheadSeconds + forwardWindowSeconds;

  // Tip fragment = earliest media key past contiguous MSE tip.
  let tipOwnership: 'local' | 'remote' | null = null;
  for (let i = 0; i < fragments.length; i++) {
    const fragment = fragments[i]!;
    const sn = trustedHlsMediaOrdinal(fragment.sn);
    if (sn == null || !fragment.url) continue;
    if (!Number.isFinite(fragment.start) || !Number.isFinite(fragment.duration) || fragment.duration <= 0) {
      continue;
    }
    if (fragment.start + fragment.duration <= tip + 0.45) continue;
    if (fragment.start > forwardHorizon) break;
    tipOwnership = args.ownershipOf(sn);
    break;
  }
  // Remote tip leaves the local origin slot idle; local/null tip keeps classic paths.
  if (tipOwnership !== 'remote') return null;

  for (let i = 0; i < fragments.length; i++) {
    const fragment = fragments[i]!;
    const sn = trustedHlsMediaOrdinal(fragment.sn);
    if (sn == null || !fragment.url) continue;
    if (!Number.isFinite(fragment.start) || !Number.isFinite(fragment.duration) || fragment.duration <= 0) {
      continue;
    }
    // Block-head only (floor(sn/6) boundary); never mid-block speculative CDN.
    if (sn % 6 !== 0) continue;
    // Already covered by contiguous tip — skip.
    if (fragment.start + fragment.duration <= tip + 0.45) continue;
    // Keep proven ordinary ≤45 untouched: only arm beyond that horizon.
    if (fragment.start <= ordinaryHorizon) continue;
    // Past prepared forward window — stop (playlist is time-ordered).
    if (fragment.start > forwardHorizon) break;
    if (args.ownershipOf(sn) !== 'local') continue;
    const prepared = toPreparedPrefetchFragment(fragment, sn);
    if (!args.isLocalOwnedMissing(prepared)) continue;
    return prepared;
  }
  return null;
}

/**
 * Fixed-seed shared forward warm: treat a fragment as already handled when it
 * is cached/in-flight, has no cooperative ownership, or is a local-owned key
 * the viewer cannot open at origin. Remote-owned keys stay eligible so paused
 * and playing tips can arm allowOrigin without waiting on hls.js FRAG_LOADING.
 *
 * Urgent tip admission must pass ready-cache presence only for `alreadyQueued`
 * — a stale waitlisted/peer job must not mask an unresolved tip hole (88295).
 * Dual warm may still pass hasFragmentOrOriginJob to avoid duplicate arms.
 */
export function isFixedSeedSharedPrefetchFragmentHandled(args: {
  ownership: 'local' | 'remote' | null | undefined;
  /** Local Direct recipe loadability; ignored for remote ownership. */
  canLoadOrigin: boolean;
  alreadyQueued: boolean;
}): boolean {
  if (args.alreadyQueued) return true;
  if (args.ownership == null) return true;
  if (args.ownership === 'local' && !args.canLoadOrigin) return true;
  return false;
}

/**
 * Fixed-seed shared remote-owner forward prefetch: one cooperative acquisition
 * (peer cache, then designated allowOrigin fill). Never opens viewer Direct.
 * Callers must wrap with `HlsSegmentStore.acquirePeer` so decoder demand joins.
 */
export async function fetchFixedSeedSharedRemoteOwnerPrefetch(
  transport: HlsPeerTransport,
  request: HlsSegmentRequest,
  ordinal: number,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  if (signal.aborted) throw new DOMException('Peer acquisition aborted', 'AbortError');
  if (!transport.requestCooperativeSegment) {
    throw new Error('No cooperative remote-owner path');
  }
  if (transport.cooperativeOrigin?.(ordinal, request.url) !== 'remote') {
    throw new Error('Expected remote cooperative ownership');
  }
  return transport.requestCooperativeSegment(request, ordinal, signal);
}

/** Gate FRAG_LOADING successor speculation: main media only, verified Direct remote ownership. */
export function isPreparedLoadingSuccessorPrefetchEligible(args: {
  enabled: boolean;
  loadingType?: string | null;
  loadingSn: unknown;
  hasPart?: boolean;
  next: PreparedPrefetchFragment | null;
  cooperativeOrigin?: 'local' | 'remote' | null;
}): boolean {
  if (!args.enabled || args.hasPart) return false;
  if (args.loadingType != null && args.loadingType !== 'main') return false;
  if (trustedHlsMediaOrdinal(args.loadingSn) == null) return false;
  if (!args.next) return false;
  // Verified Direct readiness: only when parity assigns remote ownership for SN+1.
  if (args.cooperativeOrigin === 'local') return false;
  return true;
}

/**
 * After an exact-successor cache-only miss, escalate to one remote allowOrigin owner fill
 * only while contiguous reserve sits below the urgent floor. Keeps SN+1-only speculation:
 * never origin-prefetch a second-ahead ordinal, and never escalate for local/null ownership.
 */
export function shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill(args: {
  reserve: PreparedPlaybackReserve | null | undefined;
  cooperativeOrigin: 'local' | 'remote' | null | undefined;
}): boolean {
  return args.cooperativeOrigin === 'remote'
    && Boolean(args.reserve)
    && isPreparedReserveBelowUrgentOriginFloor(args.reserve!);
}

/**
 * FRAG_LOADING exact-successor peer acquisition: cache-only first, then at most one
 * bounded remote-owner fill when `shouldEscalateAfterCacheMiss` stays true.
 * Intended to run inside `HlsSegmentStore.acquirePeer` so playback joins the same key.
 */
export async function fetchPreparedSuccessorPrefetchPeer(
  transport: HlsPeerTransport,
  request: HlsSegmentRequest,
  ordinal: number,
  signal: AbortSignal,
  options: {
    /** Re-check ownership/reserve/epoch at miss time; false keeps cache-only miss. */
    shouldEscalateAfterCacheMiss: () => boolean;
  },
): Promise<ArrayBuffer> {
  if (signal.aborted) throw new DOMException('Peer acquisition aborted', 'AbortError');
  const canOwner = Boolean(
    transport.requestCooperativeSegment
    && transport.cooperativeOrigin?.(ordinal, request.url) != null,
  );
  // Sole prepared owner already peeks cache on allowOrigin — skip short cache-only
  // when the miss gate already wants an owner fill.
  if (canOwner && transport.hasDirectSolePreparedOwner?.() && options.shouldEscalateAfterCacheMiss()) {
    return transport.requestCooperativeSegment!(request, ordinal, signal, { skipCache: true });
  }
  if (canOwner) {
    try {
      return await transport.requestCooperativeSegment!(request, ordinal, signal, { cacheOnly: true });
    } catch (error) {
      if (signal.aborted) throw error;
    }
  } else if (transport.requestCachedSegment) {
    try {
      return await transport.requestCachedSegment(request, signal);
    } catch (error) {
      if (signal.aborted) throw error;
    }
  } else {
    throw new Error('No cache-only peer path');
  }
  if (signal.aborted) throw new DOMException('Peer acquisition aborted', 'AbortError');
  // Same acquirePeer flight: playback joining SN+1 must see the owner fill, not a dead cache miss.
  if (!options.shouldEscalateAfterCacheMiss() || !transport.requestCooperativeSegment) {
    throw new Error('Prepared successor prefetch cache miss');
  }
  return transport.requestCooperativeSegment(request, ordinal, signal, { skipCache: true });
}

type LoaderConstructor = new (config: HlsConfig) => Loader<FragmentLoaderContext>;

export interface CreatePeerHlsLoaderOptions {
  mode: HlsPeerMode;
  transport: HlsPeerTransport;
  store: HlsSegmentStore;
  originLoader: LoaderConstructor;
  onTransportChange?: (transport: 'origin' | 'peer') => void;
  canLoadOrigin?: (url: string) => boolean;
  /** Current prepared playhead/buffer reserve for near-tail urgency; null when out of scope. */
  preparedPlaybackReserve?: (url: string) => PreparedPlaybackReserve | null;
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
  preparedPlaybackReserve,
  onSegmentAcquired,
}: CreatePeerHlsLoaderOptions): LoaderConstructor => class PeerHlsFragmentLoader
implements Loader<FragmentLoaderContext> {
  context: FragmentLoaderContext | null = null;
  stats: LoaderStats = createStats();
  private origin: Loader<FragmentLoaderContext> | null;
  private abortController: AbortController | null = null;
  private callbacks: LoaderCallbacks<FragmentLoaderContext> | null = null;
  private timeoutId: number | null = null;
  /** Monotonic expiry of the armed peer-path ceiling; feeds due-tail waitlist when present. */
  private loaderDeadlineAt: number | null = null;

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
      const mediaOrdinal = trustedHlsMediaOrdinal(context.frag.sn);
      const segment: CachedHlsSegment = {
        ...request,
        data,
        mediaStartSeconds: context.frag.start,
        mediaDurationSeconds: context.frag.duration,
        cachedAtMs: Date.now(),
        isInitializationSegment: context.frag.sn === 'initSegment',
        ...(mediaOrdinal != null ? { mediaOrdinal } : {}),
        acquiredVia: via,
      };
      if (publish) {
        store.put(segment);
        void transport.publishSegment?.(segment);
        onSegmentAcquired?.(segment, via);
      }
      p2pLog('segment:acquired', { via, key: request.key, bytes: data.byteLength });
      if (via === 'peer' && mediaOrdinal != null) {
      }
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
      const mediaOrdinal = trustedHlsMediaOrdinal(successContext.frag.sn);
      const segment: CachedHlsSegment = {
        ...originRequest,
        data,
        mediaStartSeconds: successContext.frag.start,
        mediaDurationSeconds: successContext.frag.duration,
        cachedAtMs: Date.now(),
        isInitializationSegment: successContext.frag.sn === 'initSegment',
        ...(mediaOrdinal != null ? { mediaOrdinal } : {}),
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
            const mediaOrdinal = trustedHlsMediaOrdinal(successContext.frag.sn);
            const segment: CachedHlsSegment = {
              ...originRequest,
              data,
              mediaStartSeconds: successContext.frag.start,
              mediaDurationSeconds: successContext.frag.duration,
              cachedAtMs: Date.now(),
              isInitializationSegment: successContext.frag.sn === 'initSegment',
              ...(mediaOrdinal != null ? { mediaOrdinal } : {}),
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

    /** Loader still bound to the current source (not destroy()/abort()/switch). */
    const loaderStillCurrent = () => Boolean(
      this.callbacks
      && this.context === context
      && this.origin
      && !this.stats.aborted,
    );
    const onDemandFailure = (controller: AbortController, error: unknown) => {
      if (controller.signal.aborted || this.stats.aborted || !loaderStillCurrent()) return;
      if (isPreparedOriginRangeAuthError(error)) {
        reportOriginAuthFailure(error);
      } else if (error instanceof PreparedOriginDemandFailed) {
        recoverFromOriginFailure(() => callbacks.onError({ code: 0, text: error.message }, context, null, this.stats));
      } else if (!isPreparedOriginRangeAbortError(error)) {
        loadRawOrigin();
      }
    };
    const ordinal = typeof context.frag.sn === 'number' ? context.frag.sn : -1;
    const ownership = ordinal >= 0 ? transport.cooperativeOrigin?.(ordinal, context.url) ?? null : null;
    const cooperative = ordinal >= 0 && Boolean(transport.requestCooperativeSegment) && ownership != null;
    const getUrgentPreparedReserve = () => {
      if (ordinal < 0 || !protectedSegment() || (canLoadOrigin && !canLoadOrigin(context.url))) return null;
      const reserve = preparedPlaybackReserve?.(context.url);
      return reserve && isNextPreparedFragmentNearReserveFloor(reserve, context.frag.start, context.frag.duration)
        ? reserve : null;
    };
    const urgentReserve = getUrgentPreparedReserve();
    const escalateRemoteOwnerFill = shouldEscalatePreparedDueTailToRemoteOwnerFill({
      urgent: Boolean(urgentReserve),
      cooperativeOrigin: ownership,
    });
    /**
     * Due-tail remote-owned: exact cache-only miss/timeout path first, then one
     * authorized allowOrigin owner fill. Never opens parallel local Direct while
     * that peer path can still settle. Skip-probe arms skip the fresh cache RTC.
     */
    const fetchDueTailPeer = async (jobSignal: AbortSignal, options?: { skipCache?: boolean }) => {
      if (escalateRemoteOwnerFill && transport.requestCooperativeSegment) {
        // Sole prepared owner: skip redundant short cache-only — owner allowOrigin
        // already peeks cache / joins in-flight fills before CDN.
        const skipCache = Boolean(options?.skipCache) || Boolean(transport.hasDirectSolePreparedOwner?.());
        if (!skipCache && transport.requestCachedSegment) {
          try {
            return await transport.requestCachedSegment(request, jobSignal);
          } catch (error) {
            if (jobSignal.aborted) throw error;
            // Cooperative cache miss / peer timeout → single owner fill below.
          }
        }
        return transport.requestCooperativeSegment(request, ordinal, jobSignal, { skipCache: true });
      }
      if (urgentReserve) {
        return transport.requestCachedSegment?.(request, jobSignal)
          ?? Promise.reject(new Error('No prepared cache peer'));
      }
      if (cooperative) {
        return transport.requestCooperativeSegment!(request, ordinal, jobSignal);
      }
      return transport.requestSegment(request, jobSignal);
    };
    /** Existing fragment-load budget (unchanged thresholds) — arm real abort expiry for due-tail. */
    const originLoadBudgetMs = Math.min(config.loadPolicy?.maxLoadTimeMs ?? 25_000, 25_000);
    const localDueTailProvideOptions = (signal: AbortSignal): SegmentProviderOptions => {
      const options: SegmentProviderOptions = {
        allowOrigin: true,
        signal,
        onPending: () => undefined,
      };
      if (!urgentReserve) return options;
      options.ownerDemandLocal = true;
      // Only when an established loader expiry exists (no invented waitlist-only deadline).
      const existingExpiry = this.loaderDeadlineAt;
      if (existingExpiry != null && existingExpiry > performance.now()) {
        options.ownerDemandDeadlineAt = existingExpiry;
      }
      return options;
    };
    /**
     * After a peer/owner miss: open local Direct/provide when prepared authority
     * is null (legacy / lease retire) or the miss is an explicit parity
     * suspension. A still-live remote plan must not open follower CDN on
     * ordinary timeout/mismatch (dual CDN under fixed-seed mutual ready).
     */
    const livePreparedOwnership = (): 'local' | 'remote' | null => (
      ordinal >= 0 ? transport.cooperativeOrigin?.(ordinal, context.url) ?? null : null
    );
    const fallBackAfterPeerMiss = (reason: string) => {
      const live = livePreparedOwnership();
      const suspensionFallback = isPreparedParitySuspensionMissReason(reason);
      if (!suspensionFallback && preparedSplitBlocksLocalDirect({
        role: live,
        remoteRequestCouldBeAdmitted: false,
      }) && live === 'remote') {
        p2pLog('segment:origin-fallback', {
          key: request.key,
          reason,
          blocked: 'prepared-remote-plan-live',
        });
        this.loaderDeadlineAt = null;
        callbacks.onError(
          { code: 0, text: 'Prepared remote owner unavailable while plan live' },
          context,
          null,
          this.stats,
        );
        return;
      }
      p2pLog('segment:origin-fallback', {
        key: request.key,
        reason,
        ...(suspensionFallback ? { suspensionFallback: true } : {}),
      });
      loadFromOrigin();
    };
    const loadFromOrigin = () => {
      if ((!cooperative && !urgentReserve) || this.stats.aborted || (canLoadOrigin && !canLoadOrigin(context.url))) {
        loadRawOrigin();
        return;
      }
      const controller = new AbortController();
      this.abortController = controller;
      // Due-tail: establish/reuse a real maxLoad abort expiry, then waitlist from it.
      if (urgentReserve) {
        const now = performance.now();
        if (this.loaderDeadlineAt == null || this.loaderDeadlineAt <= now) {
          this.loaderDeadlineAt = now + originLoadBudgetMs;
        }
        if (this.timeoutId === null) {
          const remaining = Math.max(1, this.loaderDeadlineAt - now);
          this.timeoutId = window.setTimeout(() => {
            if (controller.signal.aborted || !loaderStillCurrent()) return;
            controller.abort();
            this.timeoutId = null;
            this.loaderDeadlineAt = null;
          }, remaining);
        }
      }
      const provideResult = store.provide(request.key, localDueTailProvideOptions(controller.signal));
      void Promise.resolve(provideResult).then(data => {
        if (controller.signal.aborted || !loaderStillCurrent()) return;
        if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
        this.timeoutId = null;
        this.loaderDeadlineAt = null;
        if (data) acceptPeerData(data, 'origin', false); else loadRawOrigin();
      }, error => {
        if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
        this.timeoutId = null;
        this.loaderDeadlineAt = null;
        onDemandFailure(controller, error);
      });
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
      if (store.hasPeerJob(request.key)) {
        // Join the live peer flight — never open parallel Direct that would
        // cancel an already-progressing body for this exact key.
        void store.acquirePeer(request.key, controller.signal, jobSignal => fetchDueTailPeer(jobSignal)).then(data => {
          if (controller.signal.aborted || !loaderStillCurrent()) return;
          acceptPeerData(data);
        }, error => {
          if (controller.signal.aborted || !loaderStillCurrent()) return;
          fallBackAfterPeerMiss(
            error instanceof Error ? error.message : 'Shared peer flight failed',
          );
        });
        return;
      }
      if (urgentReserve) {
        const now = performance.now();
        if (this.loaderDeadlineAt == null || this.loaderDeadlineAt <= now) {
          this.loaderDeadlineAt = now + originLoadBudgetMs;
        }
        if (this.timeoutId === null) {
          const remaining = Math.max(1, this.loaderDeadlineAt - now);
          this.timeoutId = window.setTimeout(() => {
            if (controller.signal.aborted || !loaderStillCurrent()) return;
            controller.abort();
            this.timeoutId = null;
            this.loaderDeadlineAt = null;
          }, remaining);
        }
      }
      const provideResult = store.provide(request.key, localDueTailProvideOptions(controller.signal));
      void Promise.resolve(provideResult).then(data => {
        if (controller.signal.aborted || !loaderStillCurrent()) return;
        if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
        this.timeoutId = null;
        this.loaderDeadlineAt = null;
        if (data) acceptPeerData(data, 'origin', false); else loadRawOrigin();
      }, error => {
        if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
        this.timeoutId = null;
        this.loaderDeadlineAt = null;
        onDemandFailure(controller, error);
      });
      return;
    }
    if (mode === 'seed' && !cooperative && !urgentReserve) {
      loadFromOrigin();
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    // Discovery + one admitted origin fill + active payload each have their
    // own transport deadlines. This final ceiling only catches a broken adapter.
    // Do not arm a speculative Direct hedge that would cancel a live peer body.
    this.loaderDeadlineAt = performance.now() + 70_000;
    this.timeoutId = window.setTimeout(() => {
      if (controller.signal.aborted || !loaderStillCurrent()) return;
      // Remote-owner due-tail: keep a progressing body; only fall back after the
      // peer path itself settles (miss/timeout/owner-fill failure).
      if (escalateRemoteOwnerFill) return;
      controller.abort(); this.timeoutId = null; this.loaderDeadlineAt = null;
      if (!urgentReserve || getUrgentPreparedReserve()) {
        fallBackAfterPeerMiss('Fragment loader ceiling');
      } else {
        callbacks.onTimeout(this.stats, context, null);
      }
    }, 70_000);
    // Cache-only discovery never grants remote origin admission. A peer may
    // still be acquiring this fragment independently for its own playback.
    // Share one in-flight peer fetch per key with speculative prefetch.
    // Remote-owned due-tail: cache miss/timeout escalates to one allowOrigin fill.
    void store.acquirePeer(
      request.key,
      controller.signal,
      jobSignal => fetchDueTailPeer(jobSignal),
    ).then((data) => {
      // Hard-ceiling abort already fell back; destroy/source-switch must not authorize.
      if (controller.signal.aborted || !loaderStillCurrent()) return;
      if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
      this.loaderDeadlineAt = null;
      // Mark the whole acquisition as transfer time, including time to first byte.
      acceptPeerData(data);
    }).catch((error: unknown) => {
      // Lease/suspension rejects without aborting this controller: same-source local fallback.
      if (controller.signal.aborted || !loaderStillCurrent()) return;
      // Keep loaderDeadlineAt through loadFromOrigin so due-tail waitlist can reuse it.
      if (this.timeoutId !== null) window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
      if (urgentReserve) {
        if (!getUrgentPreparedReserve()) {
          this.loaderDeadlineAt = null;
          callbacks.onError({ code: 0, text: 'Prepared playback scope changed' }, context, null, this.stats);
          return;
        }
        // Peer path already settled (miss / owner-fill failure). Abort only tears
        // down this loader's subscriber — never hedge-cancel a still-live body.
        controller.abort();
      }
      fallBackAfterPeerMiss(
        error instanceof Error ? error.message : 'Peer segment unavailable',
      );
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
    this.loaderDeadlineAt = null;
    this.abortController?.abort();
    this.abortController = null;
    const origin = this.origin;
    this.origin = null;
    this.context = null;
    this.callbacks = null;
    origin?.destroy();
  }
};
