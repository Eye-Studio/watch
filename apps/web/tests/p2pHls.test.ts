import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { segmentQueryHash } from '../src/media/segmentQueryHash';
import {
  selectMovieOrigin,
  createHlsSegmentKey,
  createHlsPlaylistKey,
  createHlsSegmentRequest,
  createPeerHlsFragmentLoader,
  createPublishingHlsPlaylistLoader,
  comparePreparedOwnerDemandPriority,
  fetchFixedSeedSharedRemoteOwnerPrefetch,
  fetchPreparedSuccessorPrefetchPeer,
  fixedSeedLocalOriginDemandProvideOptions,
  FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS,
  FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS,
  HlsSegmentStore,
  isFixedSeedContiguousTipAdmissionUrgent,
  isFixedSeedSharedPrefetchFragmentHandled,
  isNextPreparedFragmentNearReserveFloor,
  isPreparedLoadingSuccessorPrefetchEligible,
  isPreparedNextFragmentPrefetchEnabled,
  isPreparedReserveBelowUrgentOriginFloor,
  selectExactNextMediaFragment,
  selectFixedSeedContiguousTipAdmissionFragment,
  selectFixedSeedSharedForwardPrefetchFragments,
  selectShortBlockIdleOriginBlockHeadCandidate,
  shouldAdmitPreparedContiguousTipHole,
  shouldArmPreparedContiguousTipAdmission,
  shouldChainPreparedContiguousTipRefill,
  shouldDeferLocalFixedSeedWarmProvide,
  shouldEscalatePreparedDueTailToRemoteOwnerFill,
  shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill,
  PREPARED_OWNER_MAX_ACTIVE_ORIGIN_KEYS,
  SHORT_BLOCK_ORDINARY_WARM_HORIZON_SECONDS,
  type CachedHlsSegment,
} from '../src/media/p2pHls.ts';
import {
  createPreparedSplitReadyEpoch,
  resolvePreparedOrdinalOrigin,
  selectPreparedOrdinalOwner,
} from '../src/media/preparedOrdinalOwnership';

(globalThis as typeof globalThis & { window: typeof globalThis }).window = globalThis;

const segment = (index: number, start: number, duration = 5, init = false): CachedHlsSegment => ({
  key: init ? 'init' : `segment-${index}`,
  url: init ? 'https://cdn.test/init.mp4?token=secret' : `https://cdn.test/${index}.m4s?token=secret`,
  data: Uint8Array.from([index]).buffer,
  mediaStartSeconds: start,
  mediaDurationSeconds: duration,
  cachedAtMs: index,
  isInitializationSegment: init,
});

test('segment keys preserve query identity without disclosing query values and preserve byte ranges', () => {
  assert.notEqual(
    createHlsSegmentKey({ url: 'https://cdn.test/video/42.m4s?token=one', rangeStart: 10, rangeEnd: 20 }),
    createHlsSegmentKey({ url: 'https://cdn.test/video/42.m4s?token=two', rangeStart: 10, rangeEnd: 20 }),
  );
  assert.notEqual(
    createHlsSegmentKey({ url: 'https://cdn.test/video/42.m4s', rangeStart: 10, rangeEnd: 20 }),
    createHlsSegmentKey({ url: 'https://cdn.test/video/42.m4s', rangeStart: 20, rangeEnd: 30 }),
  );
});

test('rolling cache keeps at least the latest thirty seconds', () => {
  const store = new HlsSegmentStore({ retentionSeconds: 30, maxBytes: 8 * 1024 * 1024 });
  for (let index = 0; index < 9; index += 1) store.put(segment(index, index * 5));

  assert.equal(store.get('segment-1'), null);
  for (let index = 2; index < 9; index += 1) assert.ok(store.get(`segment-${index}`));
});

test('fMP4 initialization segment remains pinned beyond the rolling window', () => {
  const store = new HlsSegmentStore({ retentionSeconds: 30 });
  store.put(segment(0, 0, 0, true));
  for (let index = 0; index < 20; index += 1) store.put(segment(index, index * 5));

  assert.ok(store.get('init'));
  assert.equal(store.get('segment-0'), null);
  assert.ok(store.get('segment-19'));
});

test('peer fragment loader obtains bytes from a peer and republishes them', async () => {
  let originConstructed = false;
  let requestedKey = '';
  let published: CachedHlsSegment | null = null;
  let activeTransport = '';
  class ForbiddenOriginLoader {
    constructor() { originConstructed = true; }
    load() { throw new Error('origin should not be loaded while peer succeeds'); }
    abort() {}
    destroy() {}
  }
  const store = new HlsSegmentStore();
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: ForbiddenOriginLoader as never,
    transport: {
      requestSegment: async (request) => {
        requestedKey = request.key;
        return Uint8Array.from([4, 2]).buffer;
      },
      publishSegment: (segment) => { published = segment; },
    },
    onTransportChange: (transport) => { activeTransport = transport; },
  });
  const loader = new LoaderClass({} as never);
  const data = await new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url: 'https://cdn.test/segment-42.m4s?token=viewer',
      rangeStart: undefined,
      rangeEnd: undefined,
      frag: { start: 42, duration: 6, sn: 7 },
      responseType: 'arraybuffer',
    } as never, {
      timeout: 500,
      loadPolicy: { maxLoadTimeMs: 500 },
    } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: (error: { text: string }) => reject(new Error(error.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });

  assert.equal(originConstructed, true);
  assert.match(requestedKey, /segment-42\.m4s/);
  assert.deepEqual(new Uint8Array(data), Uint8Array.from([4, 2]));
  assert.ok(store.get(requestedKey));
  assert.equal((published as CachedHlsSegment | null)?.key, requestedKey);
  assert.equal(activeTransport, 'peer');
  loader.destroy();
});

test('peer transfer measures elapsed acquisition and preserves every rendition byte for onward serving', async () => {
  let now = 100;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const original = Uint8Array.from({ length: 64 * 1024 + 17 }, (_, index) => (index * 73 + (index >> 8)) & 255);
  const expectedSha = createHash('sha256').update(original).digest('hex');
  const store = new HlsSegmentStore();
  let publish: CachedHlsSegment | undefined;
  let resolvePeer!: (data: ArrayBuffer) => void;
  class NoOrigin {
    load() { throw new Error('Peer transfer must not load origin'); }
    abort() {}
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: NoOrigin as never,
    transport: {
      requestSegment: () => new Promise(resolve => { resolvePeer = resolve; }),
      publishSegment: value => { publish = value; },
    },
  });
  const loader = new Loader({} as never);
  try {
    const url = 'https://cdn.test/1080p/segment-7.ts';
    const result = new Promise<ArrayBuffer>((resolve, reject) => loader.load({
      url, frag: { start: 42, duration: 6, sn: 7 }, responseType: 'arraybuffer',
    } as never, { timeout: 6000, loadPolicy: { maxLoadTimeMs: 6000 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: reject, onTimeout: () => reject(new Error('timeout')),
    } as never));
    now = 450;
    resolvePeer(original.buffer);
    const received = await result;
    const key = createHlsSegmentKey({ url });
    assert.equal(loader.stats.loading.end - loader.stats.loading.first, 350);
    assert.equal(loader.stats.loaded, original.byteLength);
    assert.notEqual(key, createHlsSegmentKey({ url: 'https://cdn.test/360p/segment-7.ts' }));
    for (const bytes of [received, store.get(key)?.data, publish?.data]) {
      assert.ok(bytes);
      assert.equal(createHash('sha256').update(new Uint8Array(bytes)).digest('hex'), expectedSha);
    }
    // No mutable alias can corrupt the bytes cached for a subsequent peer.
    original.fill(0);
    assert.equal(createHash('sha256').update(new Uint8Array(store.get(key)!.data)).digest('hex'), expectedSha);
  } finally {
    loader.destroy();
    clock.mockRestore();
  }
});

test('peer fragment loader falls back to the original HLS URL when peers miss', async () => {
  let originLoads = 0;
  let activeTransport = '';
  class WorkingOriginLoader {
    load(context: unknown, _config: unknown, callbacks: { onSuccess: (...args: unknown[]) => void }) {
      originLoads += 1;
      callbacks.onSuccess(
        { url: 'https://cdn.test/segment.m4s', data: Uint8Array.from([7, 7]).buffer, code: 200 },
        { ...({} as object), loading: { start: 0, first: 1, end: 1 } },
        context,
        null,
      );
    }
    abort() {}
    destroy() {}
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store: new HlsSegmentStore(),
    originLoader: WorkingOriginLoader as never,
    transport: { requestSegment: async () => { throw new Error('not cached'); } },
    onTransportChange: (transport) => { activeTransport = transport; },
  });
  const loader = new LoaderClass({} as never);
  const data = await new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url: 'https://cdn.test/segment.m4s',
      frag: { start: 0, duration: 6, sn: 1 },
      responseType: 'arraybuffer',
    } as never, { timeout: 500, loadPolicy: { maxLoadTimeMs: 500 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: (error: { text: string }) => reject(new Error(error.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });

  assert.equal(originLoads, 1);
  assert.equal(activeTransport, 'origin');
  assert.deepEqual(new Uint8Array(data), Uint8Array.from([7, 7]));
  loader.destroy();
});

test('successful fragment cleanup is silent and preserves the stats object held by hls.js', () => {
  let aborts = 0;
  let destroys = 0;
  class OriginLoader {
    callbacks: any;
    load(context: unknown, _config: unknown, callbacks: any) {
      this.callbacks = callbacks;
      callbacks.onSuccess({ data: new ArrayBuffer(2), code: 200 },
        { loaded: 2, total: 2 }, context, null);
    }
    abort() { this.callbacks?.onAbort(); }
    destroy() { this.callbacks = null; destroys += 1; }
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'seed', store: new HlsSegmentStore(), originLoader: OriginLoader as never,
    transport: { requestSegment: async () => new ArrayBuffer(0) },
  });
  const loader = new LoaderClass({} as never);
  const fragmentStats = loader.stats;
  loader.load({ url: 'https://cdn.test/1.ts', frag: { start: 0, duration: 2, sn: 1 } } as never,
    {} as never, {
      onSuccess: () => loader.destroy(),
      onAbort: () => { aborts += 1; loader.destroy(); },
    } as never);
  loader.destroy();
  assert.equal(aborts, 0);
  assert.equal(destroys, 1);
  assert.equal(loader.stats, fragmentStats);
  assert.equal(fragmentStats.loaded, 2);
  assert.equal(fragmentStats.aborted, false);
});

test('aborting a pending peer request notifies once even when callback destroys the loader', async () => {
  let resolvePeer!: (data: ArrayBuffer) => void;
  let successes = 0;
  let aborts = 0;
  class OriginLoader { destroy() {} }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer', store: new HlsSegmentStore(), originLoader: OriginLoader as never,
    transport: { requestSegment: () => new Promise(resolve => { resolvePeer = resolve; }) },
  });
  const loader = new LoaderClass({} as never);
  loader.load({ url: 'https://cdn.test/1.ts', frag: { start: 0, duration: 2, sn: 1 } } as never,
    { timeout: 500, loadPolicy: { maxLoadTimeMs: 500 } } as never, {
      onSuccess: () => { successes += 1; },
      onAbort: () => { aborts += 1; loader.destroy(); },
    } as never);
  loader.abort();
  loader.abort();
  resolvePeer(new ArrayBuffer(2));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(aborts, 1);
  assert.equal(successes, 0);
});


test('whole fragments use the same canonical key as native clients', () => {
  const url = 'https://cdn.test/video.ts#fragment';
  assert.equal(createHlsSegmentKey({ url }), 'https://cdn.test/video.ts|0-0');
  assert.equal(createHlsSegmentKey({ url }), createHlsSegmentKey({ url, rangeStart: 0, rangeEnd: 0 }));
  assert.equal(createHlsSegmentKey({ url, rangeStart: 100, rangeEnd: 300 }), 'https://cdn.test/video.ts|100-300');
});

test('final adapter hard ceiling expires into HTTP recovery and ignores a late peer result', async () => {
  vi.useFakeTimers();
  let originLoads = 0;
  let successes = 0;
  let peerSignal: AbortSignal | undefined;
  let resolvePeer!: (data: ArrayBuffer) => void;
  const store = new HlsSegmentStore();
  const published: number[] = [];
  class OriginLoader {
    load(context: unknown, _config: unknown, callbacks: any) {
      originLoads += 1;
      callbacks.onSuccess({ data: Uint8Array.of(9).buffer, code: 200 }, { loaded: 1, total: 1 }, context, null);
    }
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: OriginLoader as never,
    transport: {
      requestSegment: (_request, signal) => {
        peerSignal = signal;
        return new Promise(resolve => { resolvePeer = resolve; });
      },
      publishSegment: entry => { published.push(new Uint8Array(entry.data)[0]); },
    },
  });
  const loader = new Loader({} as never);
  try {
    loader.load({ url: 'https://cdn.test/timeout.ts', frag: { start: 0, duration: 2, sn: 1 } } as never,
      { timeout: 100, loadPolicy: { maxLoadTimeMs: 100 } } as never, {
        onSuccess: () => { successes += 1; },
        onTimeout: () => assert.fail('peer timeout must fall back to HTTP'),
      } as never);
    await vi.advanceTimersByTimeAsync(69_999);
    assert.equal(originLoads, 0);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(originLoads, 1);
    assert.equal(peerSignal?.aborted, true);
    assert.equal(successes, 1);
    resolvePeer(Uint8Array.of(7).buffer);
    await Promise.resolve();
    assert.equal(successes, 1);
    assert.deepEqual(published, [9]);
    assert.deepEqual(new Uint8Array(store.get('https://cdn.test/timeout.ts|0-0')!.data), Uint8Array.of(9));
  } finally { loader.destroy(); vi.useRealTimers(); }
});

test('aborting peer loading cancels its signal without HTTP or cache side effects', async () => {
  let resolvePeer!: (data: ArrayBuffer) => void;
  let peerSignal: AbortSignal | undefined;
  let aborts = 0;
  const store = new HlsSegmentStore();
  class OriginLoader {
    load() { assert.fail('cancelled playback must not start HTTP'); }
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: OriginLoader as never,
    transport: { requestSegment: (_request, signal) => {
      peerSignal = signal;
      return new Promise(resolve => { resolvePeer = resolve; });
    } },
  });
  const loader = new Loader({} as never);
  loader.load({ url: 'https://cdn.test/cancel.ts', frag: { start: 0, duration: 2, sn: 1 } } as never,
    { timeout: 100, loadPolicy: { maxLoadTimeMs: 100 } } as never, {
      onSuccess: () => assert.fail('cancelled load delivered a success'),
      onAbort: () => { aborts += 1; },
    } as never);
  loader.abort();
  assert.equal(peerSignal?.aborted, true);
  resolvePeer(Uint8Array.of(7).buffer);
  await Promise.resolve();
  assert.equal(aborts, 1);
  assert.equal(store.size, 0);
  loader.destroy();
});

test('memory cap bounds advancing high-bitrate media even within retention window', () => {
  const store = new HlsSegmentStore({ maxBytes: 8 * 1024 * 1024, retentionSeconds: 60 });
  const data = new ArrayBuffer(3 * 1024 * 1024);
  for (let index = 0; index < 4; index++) store.put({ ...segment(index, index * 5), data });
  assert.equal(store.get('segment-0'), null);
  assert.equal(store.get('segment-1'), null);
  assert.ok(store.get('segment-2'));
  assert.ok(store.get('segment-3'));
});

test('initialization pinning cannot exceed the hard memory cap', () => {
  const store = new HlsSegmentStore({ maxBytes: 8 * 1024 * 1024 });
  const data = new ArrayBuffer(3 * 1024 * 1024);
  for (let index = 0; index < 4; index++) store.put({ ...segment(index, 0, 0, true), key: `init-${index}`, data });
  const total = Array.from({ length: 4 }, (_, i) => store.get(`init-${i}`)?.data.byteLength ?? 0).reduce((a, b) => a + b, 0);
  assert.ok(total <= 8 * 1024 * 1024, `initialization cache retained ${total} bytes above limit`);
});


test('synchronous query hashing matches SHA-256 vectors including UTF-8 and padding boundaries', () => {
  const vectors = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['id=1', 'd9fc91d45c096b5e27dc6304d8015dc5cb0a959cd078ca25fafcf2333087728e'],
    ['token=one', 'd21151e793035266db338ae9a3e765558bb1a906b486a4e211a204bacda658be'],
    ['q=тест', 'a4b86d84d8f69807a8c2a8741e86d562eb3aa9f4495bf014f31c926ca6c9b82e'],
  ];
  for (const [query, expected] of vectors) assert.equal(segmentQueryHash(query), expected);
  for (const length of [1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 4096]) {
    const query = 'x'.repeat(length);
    assert.equal(segmentQueryHash(query), createHash('sha256').update(query).digest('hex'));
  }
});

test('query-selected resources retain raw parameter order, encoding and duplicate fields', () => {
  assert.equal(createHlsSegmentKey({ url: 'https://cdn.test/segment?id=1' }),
    'https://cdn.test/segment?qsha256=d9fc91d45c096b5e27dc6304d8015dc5cb0a959cd078ca25fafcf2333087728e|0-0');
  assert.equal(createHlsSegmentKey({ url: 'https://cdn.test/segment?token=one#ignored' }),
    'https://cdn.test/segment?qsha256=d21151e793035266db338ae9a3e765558bb1a906b486a4e211a204bacda658be|0-0');
  const urls = ['id=1', 'id=2', 'id=1&id=2', 'id=2&id=1', 'q=a+b', 'q=a%20b', 'q=%2F', 'q=%2f'];
  const keys = urls.map(query => createHlsSegmentKey({ url: `https://cdn.test/segment?${query}` }));
  assert.equal(new Set(keys).size, urls.length);
  assert.equal(createHlsSegmentKey({ url: 'https://cdn.test/segment?' }), createHlsSegmentKey({ url: 'https://cdn.test/segment' }));
  assert.equal(createHlsSegmentKey({ url: 'https://cdn.test/segment?q=тест' }),
    'https://cdn.test/segment?qsha256=951b14e4f373fdb2cb1c748290fc64f99373c49cbf64052ed2d2b9e9bed05448|0-0');
  const signed = createHlsSegmentKey({ url: 'https://cdn.test/segment?token=TOP_SECRET&expires=123' });
  assert.equal(signed.includes('TOP_SECRET'), false);
  assert.equal(signed.includes('expires'), false);
});

test('retrying the same fragment after HTTP failure can use a newly ready peer', async () => {
  const steps: string[] = [];
  class UnavailableOrigin {
    load(context: unknown, _config: unknown, callbacks: { onError: (...args: unknown[]) => void }) {
      steps.push('origin');
      callbacks.onError({ code: 503, text: 'unavailable' }, context, null, {});
    }
    destroy() {}
  }
  const store = new HlsSegmentStore();
  const url = 'https://cdn.test/segment.m4s';
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: UnavailableOrigin as never,
    transport: {
      requestSegment: async () => { steps.push('peer'); throw new Error('not ready'); },
      recoverSegment: async (request, signal) => {
        steps.push('recovery');
        assert.equal(request.key, createHlsSegmentKey({ url }));
        assert.equal(signal.aborted, false);
        return Uint8Array.of(13).buffer;
      },
    },
    onTransportChange: transport => { steps.push(transport); },
  });
  const loader = new Loader({} as never);
  try {
    const data = await new Promise<ArrayBuffer>((resolve, reject) => {
      loader.load({ url, frag: { start: 12, duration: 6, sn: 3 } } as never, {} as never, {
        onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
        onError: reject,
        onTimeout: () => reject(new Error('unexpected timeout')),
      } as never);
    });
    assert.deepEqual([...new Uint8Array(data)], [13]);
    assert.deepEqual(steps, ['peer', 'origin', 'recovery', 'peer']);
    assert.equal(store.get(createHlsSegmentKey({ url }))?.data.byteLength, 1);
  } finally {
    loader.destroy();
  }
});


test('peer provider offers VOD playlists under exact keys and retains their redirect bases', async () => {
  const store = new HlsSegmentStore();
  const request = 'https://cdn.test/movie.m3u8?edition=1';
  const final = 'https://edge.test/region/video.m3u8';
  const text = '#EXTM3U\n#EXTINF:5,\nclip.ts\n#EXT-X-ENDLIST\n';
  const options = { allowOrigin: false, signal: new AbortController().signal };
  const key = createHlsPlaylistKey(request);
  assert.equal(key, `${createHlsSegmentKey({ url: request })}|hls-playlist-v1`);
  store.rememberPlaylist(request, final, text);
  const data = await store.provide(key, options);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(data!)), { url: final, text });
  assert.equal(store.provide(createHlsPlaylistKey('https://cdn.test/movie.m3u8?edition=2'), options), null);
  assert.equal(store.provide(createHlsSegmentKey({ url: request }), options), null);
  store.clear({ keepRecipes: true });
  assert.ok(store.provide(key, options));
  store.clear();
  assert.equal(store.provide(key, options), null);
});

test('peer provider drops live playlists, bounds master cache, and rejects invalid redirects', () => {
  const store = new HlsSegmentStore();
  const options = { allowOrigin: false, signal: new AbortController().signal };
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nvideo.m3u8\n';
  for (let i = 0; i <= 16; i++) {
    const url = `https://cdn.test/${i}.m3u8`;
    store.rememberPlaylist(url, url, master);
  }
  assert.equal(store.provide(createHlsPlaylistKey('https://cdn.test/0.m3u8'), options), null);
  const url = 'https://cdn.test/16.m3u8';
  const key = createHlsPlaylistKey(url);
  assert.ok(store.provide(key, options));
  store.rememberPlaylist(url, url, '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nclip.ts\n');
  assert.equal(store.provide(key, options), null);
  store.rememberPlaylist(url, 'file:///private/playlist.m3u8', master);
  assert.equal(store.provide(key, options), null);
});

test('an active VOD and its master outlive the playlist TTL until the source changes', ({ onTestFinished }) => {
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  onTestFinished(() => { clock.mockRestore(); });
  const store = new HlsSegmentStore();
  const source = 'https://cdn.test/master.m3u8';
  const variant = 'https://edge.test/vod.m3u8';
  const liveMaster = 'https://cdn.test/live-master.m3u8';
  store.rememberPlaylist(source, 'https://edge.test/master.m3u8', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nvod.m3u8\n');
  store.rememberPlaylist(variant, variant, '#EXTM3U\n#EXTINF:5,\nclip.ts\n#EXT-X-ENDLIST\n');
  store.rememberPlaylist(liveMaster, liveMaster, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nlive.m3u8\n');
  now += 6 * 60_000;
  assert.ok(store.getPlaylist(createHlsPlaylistKey(source)));
  assert.ok(store.getPlaylist(createHlsPlaylistKey(variant)));
  assert.equal(store.getPlaylist(createHlsPlaylistKey(liveMaster)), null);
  store.clear();
  assert.equal(store.getPlaylist(createHlsPlaylistKey(source)), null);
  assert.equal(store.getPlaylist(createHlsPlaylistKey(variant)), null);
});

test('a playlist from the previous room member starts HLS without HTTP and keeps its redirect base', async () => {
  const url = 'https://cdn.test/next.m3u8';
  const final = 'https://edge.test/next/main.m3u8';
  const text = '#EXTM3U\n#EXTINF:5,\nclip.ts\n#EXT-X-ENDLIST\n';
  const provider = new HlsSegmentStore();
  provider.rememberPlaylist(url, final, text);
  const receiver = new HlsSegmentStore();
  const requests: string[] = [];
  class ForbiddenOriginLoader {
    load() { throw new Error('Origin should not be contacted'); }
    destroy() {}
  }
  const Loader = createPublishingHlsPlaylistLoader(ForbiddenOriginLoader as never, receiver, {
    requestSegment: async (request, signal) => {
      requests.push(request.key);
      const data = await provider.provide(request.key, { allowOrigin: false, signal });
      assert.ok(data);
      return data;
    },
  });
  const loader = new Loader({} as never);
  await new Promise<void>((resolve) => {
    loader.load({ url, deliveryDirectives: null } as never, {} as never, {
      onSuccess: (response) => {
        assert.equal(response.url, final);
        assert.equal(response.data, text);
        resolve();
      },
      onError: () => { throw new Error('Playlist unexpectedly failed'); },
      onTimeout: () => { throw new Error('Playlist unexpectedly timed out'); },
    });
  });
  loader.destroy();
  assert.deepEqual(requests, [createHlsPlaylistKey(url)]);
  assert.ok(receiver.getPlaylist(requests[0]));
  assert.equal(receiver.isOriginResource('https://edge.test/next/clip.ts'), false);
});

test('peer playlist references cannot open an origin request without an independently loaded parent', async () => {
  const url = 'https://cdn.test/private-variant.m3u8';
  const store = new HlsSegmentStore();
  class ForbiddenOriginLoader {
    load() { throw new Error('Unverified origin should not be contacted'); }
    destroy() {}
  }
  const Loader = createPublishingHlsPlaylistLoader(ForbiddenOriginLoader as never, store, {
    requestSegment: async () => { throw new Error('Peer cache miss'); },
  }, child => store.isOriginResource(child));
  const loader = new Loader({} as never);
  const failure = await new Promise<string>((resolve) => {
    loader.load({ url, deliveryDirectives: null } as never, {} as never, {
      onSuccess: () => { throw new Error('Unexpected success'); },
      onError: error => resolve(error.text),
      onTimeout: () => { throw new Error('Unexpected timeout'); },
    });
  });
  assert.match(failure, /Peer-only playlist unavailable/);
  store.trustOriginPlaylist('https://cdn.test/master.m3u8', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nprivate-variant.m3u8\n');
  assert.equal(store.isOriginResource(url), true);
  loader.destroy();
});


test('only the first room device is assigned origin while it is reachable', () => {
  assert.equal(selectMovieOrigin('seed', ['viewer'], 'seed'), 'seed');
  assert.equal(selectMovieOrigin('viewer', ['other', 'seed'], 'seed'), 'seed');
  assert.equal(selectMovieOrigin('viewer', ['other'], 'seed'), null);
  assert.equal(selectMovieOrigin('seed', [], 'seed'), null);
});

test('the HLS room seed accepts a remote-owned fragment and reports the transfer once', async () => {
  const events: string[] = [];
  const store = new HlsSegmentStore();
  class UnexpectedOrigin {
    load() { events.push('origin'); }
    destroy() {}
  }
  const url = 'https://cdn.test/remote.m4s';
  const Loader = createPeerHlsFragmentLoader({
    mode: 'seed',
    store,
    originLoader: UnexpectedOrigin as never,
    transport: {
      requestSegment: async () => { throw new Error('Expected cooperative request'); },
      cooperativeOrigin: () => 'remote',
      async requestCooperativeSegment(request, ordinal) {
        assert.equal(ordinal, 3);
        assert.equal(request.key, createHlsSegmentKey({ url }));
        events.push('remote request');
        return Uint8Array.of(17).buffer;
      },
    },
    onSegmentAcquired: (segment, via) => { events.push(`${segment.mediaStartSeconds}:${via}`); },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const loader = new Loader({} as never);
    try {
      const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
        loader.load({ url, frag: { start: 12, duration: 6, sn: 3 } } as never, {} as never, {
          onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
          onError: reject,
        } as never);
      });
      assert.deepEqual([...new Uint8Array(bytes)], [17]);
    } finally {
      loader.destroy();
    }
  }
  assert.deepEqual(events, ['remote request', '12:peer']);
});

test('peer loader falls back to local origin after lease abort while still current', async () => {
  let originLoads = 0;
  let rejectPeer!: (error: Error) => void;
  class WorkingOriginLoader {
    load(context: unknown, _config: unknown, callbacks: { onSuccess: (...args: unknown[]) => void }) {
      originLoads += 1;
      callbacks.onSuccess(
        { url: 'https://cdn.test/segment.m4s', data: Uint8Array.from([9]).buffer, code: 200 },
        { loading: { start: 0, first: 1, end: 1 } },
        context,
        null,
      );
    }
    abort() {}
    destroy() {}
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store: new HlsSegmentStore(),
    originLoader: WorkingOriginLoader as never,
    transport: {
      requestSegment: () => new Promise((_resolve, reject) => { rejectPeer = reject; }),
    },
  });
  const loader = new LoaderClass({} as never);
  const data = new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url: 'https://cdn.test/segment.m4s',
      frag: { start: 0, duration: 6, sn: 1 },
      responseType: 'arraybuffer',
    } as never, { timeout: 500, loadPolicy: { maxLoadTimeMs: 500 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: (error: { text: string }) => reject(new Error(error.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });
  rejectPeer(new DOMException('Prepared parity suspended', 'AbortError'));
  assert.deepEqual(new Uint8Array(await data), Uint8Array.from([9]));
  assert.equal(originLoads, 1);
  loader.destroy();
});

test('destroyed peer loader must not authorize a stale peer callback after source switch', async () => {
  let originLoads = 0;
  let resolvePeer!: (data: ArrayBuffer) => void;
  class CountingOrigin {
    load() { originLoads += 1; }
    abort() {}
    destroy() {}
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store: new HlsSegmentStore(),
    originLoader: CountingOrigin as never,
    transport: {
      requestSegment: () => new Promise((resolve) => { resolvePeer = resolve; }),
    },
  });
  const loader = new LoaderClass({} as never);
  let succeeded = false;
  loader.load({
    url: 'https://cdn.test/old-source.m4s',
    frag: { start: 0, duration: 6, sn: 1 },
    responseType: 'arraybuffer',
  } as never, { timeout: 500, loadPolicy: { maxLoadTimeMs: 500 } } as never, {
    onSuccess: () => { succeeded = true; },
    onError: () => undefined,
    onTimeout: () => undefined,
    onAbort: () => undefined,
  } as never);
  loader.destroy();
  resolvePeer(Uint8Array.from([1, 2, 3]).buffer);
  await Promise.resolve();
  assert.equal(succeeded, false);
  assert.equal(originLoads, 0);
});

test('prepared reserve admission applies only to the next contiguous fragment near the 30s floor', () => {
  assert.equal(isNextPreparedFragmentNearReserveFloor({ playheadSeconds: 10, bufferedThroughSeconds: 51 }, 51.1, 2), true);
  assert.equal(isNextPreparedFragmentNearReserveFloor({ playheadSeconds: 10, bufferedThroughSeconds: 39 }, 39, 2), true);
  assert.equal(isNextPreparedFragmentNearReserveFloor({ playheadSeconds: 10, bufferedThroughSeconds: 10 }, 10, 2), true);
  assert.equal(isNextPreparedFragmentNearReserveFloor({ playheadSeconds: 10, bufferedThroughSeconds: 55 }, 55, 2), false);
  assert.equal(isNextPreparedFragmentNearReserveFloor({ playheadSeconds: 10, bufferedThroughSeconds: 48 }, 52, 2), false);
  assert.equal(isNextPreparedFragmentNearReserveFloor({ playheadSeconds: 10, bufferedThroughSeconds: 48 }, 47.8, .1), false);
});

test('urgent reserve floor is contiguous ahead strictly below 38s', () => {
  const below = { playheadSeconds: 2, bufferedThroughSeconds: 39 }; // ahead 37
  const atFloor = { playheadSeconds: 2, bufferedThroughSeconds: 40 }; // ahead 38
  const above = { playheadSeconds: 2, bufferedThroughSeconds: 42 }; // ahead 40
  assert.equal(isPreparedReserveBelowUrgentOriginFloor(below), true);
  assert.equal(isPreparedReserveBelowUrgentOriginFloor(atFloor), false);
  assert.equal(isPreparedReserveBelowUrgentOriginFloor(above), false);
});

test('local fixed-seed warm defers only while playing with healthy reserve and congested movie DC', () => {
  const healthy = {
    playheadSeconds: 10,
    bufferedThroughSeconds: 10 + FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS,
  };
  const tipUrgent = {
    playheadSeconds: 10,
    bufferedThroughSeconds: 10 + FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS - 1,
  };
  const deferring = {
    playing: true,
    fixedSeedSharedPrefetch: true,
    ownership: 'local' as const,
    reserve: healthy,
    movieOutboundCongested: true,
  };
  assert.equal(shouldDeferLocalFixedSeedWarmProvide(deferring), true);
  assert.equal(shouldDeferLocalFixedSeedWarmProvide({ ...deferring, playing: false }), false, 'paused warm stays ungated');
  assert.equal(shouldDeferLocalFixedSeedWarmProvide({ ...deferring, reserve: tipUrgent }), false, 'tip-urgent reserve keeps warm');
  assert.equal(shouldDeferLocalFixedSeedWarmProvide({ ...deferring, reserve: null }), false, 'unknown reserve is not treated as healthy');
  assert.equal(shouldDeferLocalFixedSeedWarmProvide({ ...deferring, movieOutboundCongested: false }), false);
  assert.equal(shouldDeferLocalFixedSeedWarmProvide({ ...deferring, ownership: 'remote' }), false, 'remote owner fills stay ungated');
  assert.equal(shouldDeferLocalFixedSeedWarmProvide({ ...deferring, ownership: null }), false);
  assert.equal(
    shouldDeferLocalFixedSeedWarmProvide({ ...deferring, fixedSeedSharedPrefetch: false }),
    false,
    'classic non-fixed warm stays ungated',
  );
  assert.equal(isFixedSeedContiguousTipAdmissionUrgent(tipUrgent), true);
  assert.equal(isFixedSeedContiguousTipAdmissionUrgent(healthy), false);
});

test('exact next-fragment selector returns only the loading SN contiguous successor', () => {
  const fragments = [
    { sn: 'initSegment', url: 'https://cdn.test/init.mp4', start: 0, duration: 0, cc: 0 },
    { sn: 10, url: 'https://cdn.test/10.m4s', start: 20, duration: 2, cc: 0, byteRangeStartOffset: 0, byteRangeEndOffset: 100 },
    { sn: 11, url: 'https://cdn.test/11.m4s', start: 22, duration: 2, cc: 0, byteRangeStartOffset: 100, byteRangeEndOffset: 200 },
    { sn: 12, url: 'https://cdn.test/12.m4s', start: 24, duration: 2, cc: 0 },
    { sn: 13, url: 'https://cdn.test/13.m4s', start: 30, duration: 2, cc: 1 },
  ];
  const next = selectExactNextMediaFragment(fragments, 10, 20);
  assert.equal(next?.sn, 11);
  assert.equal(next?.start, 22);
  assert.equal(next?.rangeStart, 100);
  assert.equal(next?.rangeEnd, 200);
  assert.equal(selectExactNextMediaFragment(fragments, 11, 20)?.sn, 12);
  assert.equal(selectExactNextMediaFragment(fragments, 12, 20), null); // gap + cc change before 13
  assert.equal(selectExactNextMediaFragment(fragments, 10, 20, 1), null); // beyond forward window
  assert.equal(selectExactNextMediaFragment(fragments, 9, 20), null); // loading SN absent
  assert.equal(selectExactNextMediaFragment(
    [
      { sn: 10, url: 'https://cdn.test/10.m4s', start: 20, duration: 2, cc: 0 },
      { sn: 11, url: 'https://cdn.test/11.m4s', start: 22, duration: 2, cc: 1 },
    ],
    10,
    20,
  ), null); // map/cc discontinuity
});

test('FRAG_LOADING successor eligibility requires prepared rollout and verified Direct remote ownership', () => {
  const next = { sn: 11, url: 'https://cdn.test/11.m4s', start: 22, duration: 2 };
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingType: 'main', loadingSn: 10, next, cooperativeOrigin: 'remote',
  }), true);
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingType: 'main', loadingSn: 10, next, cooperativeOrigin: null,
  }), true);
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: false, loadingType: 'main', loadingSn: 10, next, cooperativeOrigin: 'remote',
  }), false);
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingType: 'audio', loadingSn: 10, next, cooperativeOrigin: 'remote',
  }), false);
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingType: 'main', loadingSn: 'initSegment', next, cooperativeOrigin: 'remote',
  }), false);
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingType: 'main', loadingSn: 10, next, hasPart: true, cooperativeOrigin: 'remote',
  }), false);
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingType: 'main', loadingSn: 10, next, cooperativeOrigin: 'local',
  }), false);
  try {
    vi.stubEnv('VITE_WATCH_PREPARED_PARITY_SUSPENSION', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_FIXED_SEED', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_SPLIT', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', undefined);
    assert.equal(isPreparedNextFragmentPrefetchEnabled(), false);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', 'true');
    assert.equal(isPreparedNextFragmentPrefetchEnabled(), true);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', 'true');
    assert.equal(isPreparedNextFragmentPrefetchEnabled(), true);
    vi.stubEnv('VITE_WATCH_PREPARED_ORDINAL_BLOCK_6', undefined);
    vi.stubEnv('VITE_WATCH_PREPARED_PARITY_SUSPENSION', 'true');
    assert.equal(isPreparedNextFragmentPrefetchEnabled(), true);
  } finally {
    vi.unstubAllEnvs();
  }
});

test('exact successor owner-fill gate is remote-only below the urgent reserve floor', () => {
  const below = { playheadSeconds: 2, bufferedThroughSeconds: 39 }; // ahead 37
  const atFloor = { playheadSeconds: 2, bufferedThroughSeconds: 40 }; // ahead 38
  assert.equal(shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
    reserve: below, cooperativeOrigin: 'remote',
  }), true);
  assert.equal(shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
    reserve: atFloor, cooperativeOrigin: 'remote',
  }), false);
  assert.equal(shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
    reserve: below, cooperativeOrigin: 'local',
  }), false);
  assert.equal(shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
    reserve: below, cooperativeOrigin: null,
  }), false);
  assert.equal(shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
    reserve: null, cooperativeOrigin: 'remote',
  }), false);
});

test('two consecutive missing segments escalate only earliest remote successor; playback joins prefetch', async () => {
  const frags = [
    { sn: 10, url: 'https://cdn.test/u10.m4s', start: 0, duration: 4 },
    { sn: 11, url: 'https://cdn.test/u11.m4s', start: 4, duration: 4 },
    { sn: 12, url: 'https://cdn.test/u12.m4s', start: 8, duration: 4 },
  ];
  const next = selectExactNextMediaFragment(frags, 10, 0);
  assert.equal(next?.sn, 11); // not 12
  assert.equal(isPreparedLoadingSuccessorPrefetchEligible({
    enabled: true, loadingSn: 10, next, cooperativeOrigin: 'remote',
  }), true);
  assert.equal(comparePreparedOwnerDemandPriority(
    { mediaOrdinal: 11, deadlineAt: 100, preferLocal: false },
    { mediaOrdinal: 12, deadlineAt: 1, preferLocal: true },
  ) < 0, true);

  const store = new HlsSegmentStore();
  const request11 = createHlsSegmentRequest({ url: next!.url });
  const request12 = createHlsSegmentRequest({ url: frags[2]!.url });
  const ordered: string[] = [];
  let ownerStarts = 0;
  let releaseOwner!: (value: ArrayBuffer) => void;
  const ownerPending = new Promise<ArrayBuffer>(resolve => { releaseOwner = resolve; });
  const transport = {
    cooperativeOrigin: (ordinal: number) => (ordinal === 11 || ordinal === 12 ? 'remote' as const : null),
    requestSegment: async () => {
      throw new Error('ordinary requestSegment must not run');
    },
    async requestCooperativeSegment(
      req: ReturnType<typeof createHlsSegmentRequest>,
      ordinal: number,
      _signal: AbortSignal,
      options?: { cacheOnly?: boolean; skipCache?: boolean },
    ) {
      if (ordinal === 12 || req.key === request12.key) {
        throw new Error('second-ahead ordinal must not be origin-prefetched');
      }
      assert.equal(ordinal, 11);
      if (options?.cacheOnly) {
        ordered.push('cache');
        throw new Error('Cache miss');
      }
      assert.equal(options?.skipCache, true);
      ordered.push('owner');
      ownerStarts += 1;
      return ownerPending;
    },
  };

  const belowFloor = { playheadSeconds: 0, bufferedThroughSeconds: 4 }; // ahead 4 < 38
  const prefetch = store.acquirePeer(request11.key, new AbortController().signal, jobSignal => (
    fetchPreparedSuccessorPrefetchPeer(transport, request11, 11, jobSignal, {
      shouldEscalateAfterCacheMiss: () => shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
        reserve: belowFloor,
        cooperativeOrigin: transport.cooperativeOrigin(11),
      }),
    })
  ));

  class ForbiddenOrigin {
    load() { throw new Error('origin must not run while owner fill is live'); }
    abort() {}
    destroy() {}
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: ForbiddenOrigin as never,
    canLoadOrigin: () => true,
    preparedPlaybackReserve: () => belowFloor,
    transport: {
      ...transport,
      requestCachedSegment: async () => {
        throw new Error('loader must join prefetch peer job');
      },
    },
  });
  const loader = new LoaderClass({} as never);
  const playback = new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url: request11.url,
      frag: { start: 4, duration: 4, sn: 11 },
      responseType: 'arraybuffer',
    } as never, { timeout: 5_000, loadPolicy: { maxLoadTimeMs: 5_000 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: (error: { text: string }) => reject(new Error(error.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });

  await vi.waitFor(() => assert.deepEqual(ordered, ['cache', 'owner']));
  assert.equal(ownerStarts, 1);
  assert.equal(store.hasPeerJob(request11.key), true);
  assert.equal(store.hasPeerJob(request12.key), false);

  releaseOwner(Uint8Array.from([1, 2, 3]).buffer);
  const [prefetchData, playbackData] = await Promise.all([prefetch, playback]);
  assert.deepEqual([...new Uint8Array(prefetchData)], [1, 2, 3]);
  assert.deepEqual([...new Uint8Array(playbackData)], [1, 2, 3]);
  assert.equal(ownerStarts, 1);
  assert.deepEqual(ordered, ['cache', 'owner']);
  loader.destroy();
});

test('exact successor prefetch stays cache-only above the urgent floor', async () => {
  const request = createHlsSegmentRequest({ url: 'https://cdn.test/u11.m4s' });
  const ordered: string[] = [];
  const transport = {
    cooperativeOrigin: () => 'remote' as const,
    requestSegment: async () => {
      throw new Error('unused');
    },
    async requestCooperativeSegment(
      _req: ReturnType<typeof createHlsSegmentRequest>,
      _ordinal: number,
      _signal: AbortSignal,
      options?: { cacheOnly?: boolean; skipCache?: boolean },
    ) {
      if (options?.cacheOnly) {
        ordered.push('cache');
        throw new Error('Cache miss');
      }
      ordered.push('owner');
      return Uint8Array.of(9).buffer;
    },
  };
  await assert.rejects(
    () => fetchPreparedSuccessorPrefetchPeer(transport, request, 11, new AbortController().signal, {
      shouldEscalateAfterCacheMiss: () => shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
        reserve: { playheadSeconds: 0, bufferedThroughSeconds: 40 }, // ahead 40
        cooperativeOrigin: 'remote',
      }),
    }),
    /cache miss/i,
  );
  assert.deepEqual(ordered, ['cache']);
});

test('sole prepared owner successor prefetch skips redundant cache-only before owner fill', async () => {
  const request = createHlsSegmentRequest({ url: 'https://cdn.test/u11.m4s' });
  const ordered: string[] = [];
  const transport = {
    cooperativeOrigin: () => 'remote' as const,
    hasDirectSolePreparedOwner: () => true,
    requestSegment: async () => {
      throw new Error('unused');
    },
    requestCachedSegment: async () => {
      ordered.push('cached-segment');
      throw new Error('must not probe cache-only');
    },
    async requestCooperativeSegment(
      _req: ReturnType<typeof createHlsSegmentRequest>,
      _ordinal: number,
      _signal: AbortSignal,
      options?: { cacheOnly?: boolean; skipCache?: boolean },
    ) {
      if (options?.cacheOnly) {
        ordered.push('cache');
        throw new Error('must not cache-only');
      }
      assert.equal(options?.skipCache, true);
      ordered.push('owner');
      return Uint8Array.of(3).buffer;
    },
  };
  const data = await fetchPreparedSuccessorPrefetchPeer(
    transport,
    request,
    11,
    new AbortController().signal,
    {
      shouldEscalateAfterCacheMiss: () => shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
        reserve: { playheadSeconds: 0, bufferedThroughSeconds: 4 },
        cooperativeOrigin: 'remote',
      }),
    },
  );
  assert.deepEqual([...new Uint8Array(data)], [3]);
  assert.deepEqual(ordered, ['owner']);
});

test('peer acquirePeer single-flights a key and stays cache-only', async () => {
  const store = new HlsSegmentStore();
  const key = createHlsSegmentKey({ url: 'https://cdn.test/next.m4s' });
  let starts = 0;
  let release!: (value: ArrayBuffer) => void;
  const body = Uint8Array.from([3, 4, 5]).buffer;
  const first = store.acquirePeer(key, new AbortController().signal, () => {
    starts += 1;
    return new Promise<ArrayBuffer>(resolve => { release = resolve; });
  });
  const second = store.acquirePeer(key, new AbortController().signal, () => {
    starts += 1;
    return Promise.reject(new Error('must join'));
  });
  assert.equal(starts, 1);
  assert.equal(store.hasPeerJob(key), true);
  assert.equal(store.hasFragmentOrOriginJob(key), true);
  release(body);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.byteLength, 3);
  assert.equal(b.byteLength, 3);
  assert.equal(store.hasPeerJob(key), false);
});

test('fragment loader joins an in-flight prefetch peer job without a second request', async () => {
  const store = new HlsSegmentStore();
  const url = 'https://cdn.test/prefetch-11.m4s';
  const request = createHlsSegmentRequest({ url });
  let peerStarts = 0;
  let release!: (value: ArrayBuffer) => void;
  const pending = new Promise<ArrayBuffer>(resolve => { release = resolve; });
  void store.acquirePeer(request.key, new AbortController().signal, () => {
    peerStarts += 1;
    return pending;
  });
  class ForbiddenOrigin {
    load() { throw new Error('origin must not run'); }
    abort() {}
    destroy() {}
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: ForbiddenOrigin as never,
    transport: {
      requestSegment: async () => {
        peerStarts += 1;
        throw new Error('loader must join prefetch flight');
      },
    },
  });
  const loader = new LoaderClass({} as never);
  const done = new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url,
      frag: { start: 22, duration: 2, sn: 11 },
      responseType: 'arraybuffer',
    } as never, { timeout: 500, loadPolicy: { maxLoadTimeMs: 500 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: (error: { text: string }) => reject(new Error(error.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });
  release(Uint8Array.from([9, 8, 7]).buffer);
  const data = await done;
  assert.deepEqual([...new Uint8Array(data)], [9, 8, 7]);
  assert.equal(peerStarts, 1);
  loader.destroy();
});

test('fLoader join completes from delayed exact-key cache put while peer flight stays unresolved', async () => {
  // 78020: joinProvide + readyTip=1 while FRAG_LOADING never buffered — peer/provide
  // join must race keyed cache-ready so a later matching put can feed MSE once.
  const store = new HlsSegmentStore();
  const url = 'https://cdn.test/tip-409.m4s';
  const request = createHlsSegmentRequest({ url });
  store.register({
    key: request.key,
    url,
    mediaStartSeconds: 818,
    mediaDurationSeconds: 2,
    mediaOrdinal: 409,
  });
  let peerStarts = 0;
  let originLoads = 0;
  let successCount = 0;
  void store.acquirePeer(request.key, new AbortController().signal, () => {
    peerStarts += 1;
    // Deliberately never settles — mirrors an unresolved prior acquisition.
    return new Promise<ArrayBuffer>(() => {});
  });
  assert.equal(store.hasPeerJob(request.key), true);

  class CountingOrigin {
    load() {
      originLoads += 1;
      throw new Error('origin must not run after cache-ready join');
    }
    abort() {}
    destroy() {}
  }
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: CountingOrigin as never,
    transport: {
      requestSegment: async () => {
        peerStarts += 1;
        throw new Error('loader must join existing peer flight');
      },
    },
  });
  const loader = new LoaderClass({} as never);
  const done = new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url,
      frag: { start: 818, duration: 2, sn: 409 },
      responseType: 'arraybuffer',
    } as never, { timeout: 5_000, loadPolicy: { maxLoadTimeMs: 5_000 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => {
        successCount += 1;
        resolve(response.data);
      },
      onError: (error: { text: string }) => reject(new Error(error.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });

  const body = Uint8Array.from([4, 0, 9]);
  await new Promise<void>(resolve => { setTimeout(resolve, 0); });
  store.put({
    ...request,
    data: body.buffer,
    mediaStartSeconds: 818,
    mediaDurationSeconds: 2,
    cachedAtMs: Date.now(),
    mediaOrdinal: 409,
    acquiredVia: 'origin',
  });

  const data = await done;
  assert.deepEqual([...new Uint8Array(data)], [4, 0, 9]);
  assert.equal(successCount, 1);
  assert.equal(peerStarts, 1);
  assert.equal(originLoads, 0);
  assert.equal(store.hasPeerJob(request.key), false);
  assert.ok(store.get(request.key));
  loader.destroy();
});

test('provide join completes from delayed peer put without starting duplicate CDN', async () => {
  const store = new HlsSegmentStore({ fixedSeedSharedPrefetch: true });
  const url = 'https://cdn.test/tip-410.m4s';
  const request = createHlsSegmentRequest({ url });
  store.register({
    key: request.key,
    url,
    mediaStartSeconds: 820,
    mediaDurationSeconds: 2,
    mediaOrdinal: 410,
  });
  let fetchStarts = 0;
  const hanging = new AbortController();
  const slotPromises: Promise<ArrayBuffer | null>[] = [];
  // Fill both active CDN slots so a third exact key would otherwise wait forever.
  for (const sn of [411, 412]) {
    const otherUrl = `https://cdn.test/tip-${sn}.m4s`;
    const other = createHlsSegmentRequest({ url: otherUrl });
    store.register({
      key: other.key,
      url: otherUrl,
      mediaStartSeconds: sn * 2,
      mediaDurationSeconds: 2,
      mediaOrdinal: sn,
    });
    const pending = store.provide(other.key, {
      allowOrigin: true,
      signal: hanging.signal,
      onPending: () => {},
      ownerDemandDeadlineAt: performance.now() + 60_000,
      ownerDemandLocal: true,
    }, async () => {
      fetchStarts += 1;
      return new Promise<Response>(() => {});
    });
    assert.ok(pending instanceof Promise);
    slotPromises.push(pending as Promise<ArrayBuffer | null>);
  }
  assert.equal(store.admittedOriginExactKeyCount(), 2);

  const joinSignal = new AbortController();
  const joined = store.provide(request.key, {
    allowOrigin: true,
    signal: joinSignal.signal,
    onPending: () => {},
    ownerDemandDeadlineAt: performance.now() + 60_000,
    ownerDemandLocal: true,
  }, async () => {
    fetchStarts += 1;
    return new Promise<Response>(() => {});
  });
  assert.ok(joined instanceof Promise);
  assert.equal(store.waitingOriginExactKeyCount() >= 1 || store.hasFragmentOrOriginJob(request.key), true);

  const body = Uint8Array.from([4, 1, 0]);
  await new Promise<void>(resolve => { setTimeout(resolve, 0); });
  store.put({
    ...request,
    data: body.buffer,
    mediaStartSeconds: 820,
    mediaDurationSeconds: 2,
    cachedAtMs: Date.now(),
    mediaOrdinal: 410,
    acquiredVia: 'peer',
  });

  const data = await joined;
  assert.ok(data);
  assert.deepEqual([...new Uint8Array(data!)], [4, 1, 0]);
  // Tip 410 must not have started its own CDN body once cache-ready won.
  assert.equal(fetchStarts, 2);
  hanging.abort();
  await Promise.allSettled(slotPromises);
});

test.each([
  // ownership null: exact cache-only miss → local Direct (emergency/unprepared).
  ['immediate cache miss', true, 'miss', 'none', ['cache'], 'origin'],
  // remote-owned cache hit: no owner fill, no Direct.
  ['healthy cached peer', true, 'peer', 'remote', ['cache'], 'peer'],
  // Not near due-tail (unauthorized reserve null): ordinary cooperative owner path only.
  ['unauthorized origin', false, 'miss', 'remote', ['owner'], 'blocked'],
  // remote-owned mid-probe scope loss: cache → owner attempt → stale (no Direct).
  ['stale scope', true, 'stale', 'remote', ['cache', 'owner'], 'stale'],
  // seek aborts the cache probe before owner fill.
  ['seek aborts pending probe', true, 'seek', 'remote', ['cache'], 'aborted'],
] as const)('prepared recovery handles %s without an origin race', async (
  _case, authorized, action, ownership, expectedCalls, expected,
) => {
  const { configurePreparedOriginRangePlaylist } = await import('../src/media/preparedOriginRange');
  const origin = 'https://qa.example';
  const path = origin + '/api/prepared-renditions/abC123_-/scope/1/';
  const url = path + 'seg_00020.m4s';
  vi.stubGlobal('location', { origin });
  configurePreparedOriginRangePlaylist(path + 'index.m3u8');
  const store = new HlsSegmentStore();
  const calls: string[] = [];
  let current = true;
  let peerSignal: AbortSignal | undefined;
  let finishPeer: ((error: Error) => void) | undefined;
  const provide = vi.spyOn(store, 'provide').mockImplementation((_key, options) => {
    assert.equal(peerSignal?.aborted, true);
    assert.equal(options.allowOrigin, true);
    return Uint8Array.of(7).buffer;
  });
  class ForbiddenRawOrigin {
    load() { throw new Error('Expected coalesced store path'); }
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: ForbiddenRawOrigin as never,
    canLoadOrigin: () => authorized,
    preparedPlaybackReserve: () => authorized && current ? { playheadSeconds: 2, bufferedThroughSeconds: 40 } : null,
    transport: {
      requestSegment: () => Promise.reject(new Error('expected cooperative route')),
      cooperativeOrigin: () => ownership === 'remote' ? 'remote' : null,
      requestCooperativeSegment(_request, _ordinal, _signal, options) {
        calls.push('owner');
        // Due-tail post-miss / skip-probe owner fills set skipCache; ordinary cooperative does not.
        if (expectedCalls.includes('cache')) assert.equal(options?.skipCache, true);
        return Promise.reject(new Error('origin unavailable'));
      },
      requestCachedSegment(_request, signal) {
        peerSignal = signal;
        calls.push('cache');
        if (action === 'peer') return Promise.resolve(Uint8Array.of(9).buffer);
        if (action === 'miss') return Promise.reject(new Error('Cache miss'));
        return new Promise((_, reject) => { finishPeer = reject; });
      },
    },
  });
  const loader = new Loader({} as never);
  try {
    const done = new Promise<string>((resolve, reject) => {
      loader.load({ url, frag: { start: 40, duration: 2, sn: 20 } } as never, {} as never, {
        onSuccess: ({ data }) => resolve(new Uint8Array(data as ArrayBuffer)[0] === 7 ? 'origin' : 'peer'),
        onError: ({ text }) => resolve(text.includes('scope changed') ? 'stale' : 'blocked'),
        onAbort: () => resolve('aborted'),
        onTimeout: () => reject(new Error('timeout')),
      });
    });
    assert.equal(provide.mock.calls.length, 0);
    if (action === 'stale') { current = false; finishPeer?.(new Error('Cache miss')); }
    if (action === 'seek') { loader.abort(); finishPeer?.(new Error('Cache miss after abort')); }
    assert.equal(await done, expected);
    assert.deepEqual(calls, [...expectedCalls]);
    assert.equal(provide.mock.calls.length, expected === 'origin' ? 1 : 0);
  } finally {
    loader.destroy();
    configurePreparedOriginRangePlaylist(null);
    vi.unstubAllGlobals();
  }
});

test('due-tail remote-owner escalates cache miss to one owner fill before local Direct', async () => {
  assert.equal(shouldEscalatePreparedDueTailToRemoteOwnerFill({
    urgent: true, cooperativeOrigin: 'remote',
  }), true);
  assert.equal(shouldEscalatePreparedDueTailToRemoteOwnerFill({
    urgent: true, cooperativeOrigin: 'local',
  }), false);
  assert.equal(shouldEscalatePreparedDueTailToRemoteOwnerFill({
    urgent: false, cooperativeOrigin: 'remote',
  }), false);
  assert.equal(shouldEscalatePreparedDueTailToRemoteOwnerFill({
    urgent: true, cooperativeOrigin: null,
  }), false);

  const { configurePreparedOriginRangePlaylist } = await import('../src/media/preparedOriginRange');
  const origin = 'https://qa.example';
  const path = origin + '/api/prepared-renditions/abC123_-/scope/1/';
  const url = path + 'seg_00020.m4s';
  vi.stubGlobal('location', { origin });
  configurePreparedOriginRangePlaylist(path + 'index.m3u8');
  const store = new HlsSegmentStore();
  const order: string[] = [];
  let ownerSignal: AbortSignal | undefined;
  let releaseOwner!: (data: ArrayBuffer) => void;
  const ownerPending = new Promise<ArrayBuffer>((resolve) => { releaseOwner = resolve; });
  const provide = vi.spyOn(store, 'provide').mockImplementation(() => {
    order.push('origin');
    return Uint8Array.of(7).buffer;
  });
  class ForbiddenRawOrigin {
    load() { throw new Error('Expected coalesced store path'); }
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: ForbiddenRawOrigin as never,
    canLoadOrigin: () => true,
    preparedPlaybackReserve: () => ({ playheadSeconds: 2, bufferedThroughSeconds: 40 }),
    transport: {
      requestSegment: () => Promise.reject(new Error('expected due-tail remote path')),
      cooperativeOrigin: () => 'remote',
      async requestCachedSegment(_request, signal) {
        order.push('cache');
        assert.equal(signal.aborted, false);
        throw new Error('Cache miss');
      },
      async requestCooperativeSegment(_request, ordinal, signal, options) {
        order.push('owner');
        assert.equal(ordinal, 20);
        assert.equal(options?.skipCache, true);
        ownerSignal = signal;
        // Live before response — not the post-settle acquirePeer cleanup abort.
        assert.equal(signal.aborted, false);
        assert.equal(provide.mock.calls.length, 0);
        return ownerPending;
      },
    },
  });
  const loader = new Loader({} as never);
  try {
    const done = new Promise<string>((resolve, reject) => {
      loader.load({ url, frag: { start: 40, duration: 2, sn: 20 } } as never, {} as never, {
        onSuccess: ({ data }) => resolve(new Uint8Array(data as ArrayBuffer)[0] === 9 ? 'peer' : 'origin'),
        onError: ({ text }) => reject(new Error(text)),
        onAbort: () => reject(new Error('aborted')),
        onTimeout: () => reject(new Error('timeout')),
      });
    });
    await vi.waitFor(() => assert.deepEqual(order, ['cache', 'owner']));
    // Bytes still pending: hedge must not abort a live remote-owner body.
    assert.equal(ownerSignal?.aborted, false);
    assert.equal(provide.mock.calls.length, 0);
    releaseOwner(Uint8Array.of(9).buffer);
    assert.equal(await done, 'peer');
    assert.deepEqual(order, ['cache', 'owner']);
    assert.equal(provide.mock.calls.length, 0);
    // Last acquirePeer subscriber finishes → shared job controller abort (success cleanup).
    assert.equal(ownerSignal?.aborted, true);
  } finally {
    loader.destroy();
    configurePreparedOriginRangePlaylist(null);
    vi.unstubAllGlobals();
  }
});

test('due-tail sole prepared owner skips redundant cache-only before owner fill', async () => {
  const { configurePreparedOriginRangePlaylist } = await import('../src/media/preparedOriginRange');
  const origin = 'https://qa.example';
  const path = origin + '/api/prepared-renditions/abC123_-/scope/1/';
  const url = path + 'seg_00020.m4s';
  vi.stubGlobal('location', { origin });
  configurePreparedOriginRangePlaylist(path + 'index.m3u8');
  const store = new HlsSegmentStore();
  const order: string[] = [];
  class ForbiddenRawOrigin {
    load() { throw new Error('Expected coalesced store path'); }
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: ForbiddenRawOrigin as never,
    canLoadOrigin: () => true,
    preparedPlaybackReserve: () => ({ playheadSeconds: 2, bufferedThroughSeconds: 40 }),
    transport: {
      requestSegment: () => Promise.reject(new Error('expected due-tail remote path')),
      cooperativeOrigin: () => 'remote',
      hasDirectSolePreparedOwner: () => true,
      async requestCachedSegment() {
        order.push('cache');
        throw new Error('must not probe cache-only for sole owner');
      },
      async requestCooperativeSegment(_request, ordinal, _signal, options) {
        order.push('owner');
        assert.equal(ordinal, 20);
        assert.equal(options?.skipCache, true);
        return Uint8Array.of(9).buffer;
      },
    },
  });
  const loader = new Loader({} as never);
  try {
    const done = new Promise<string>((resolve, reject) => {
      loader.load({ url, frag: { start: 40, duration: 2, sn: 20 } } as never, {} as never, {
        onSuccess: ({ data }) => resolve(new Uint8Array(data as ArrayBuffer)[0] === 9 ? 'peer' : 'origin'),
        onError: ({ text }) => reject(new Error(text)),
        onAbort: () => reject(new Error('aborted')),
        onTimeout: () => reject(new Error('timeout')),
      });
    });
    assert.equal(await done, 'peer');
    assert.deepEqual(order, ['owner']);
  } finally {
    loader.destroy();
    configurePreparedOriginRangePlaylist(null);
    vi.unstubAllGlobals();
  }
});

test('due-tail remote-owner owner-fill failure falls back once without duplicate CDN while peer progresses', async () => {
  const { configurePreparedOriginRangePlaylist } = await import('../src/media/preparedOriginRange');
  const origin = 'https://qa.example';
  const path = origin + '/api/prepared-renditions/abC123_-/scope/1/';
  const url = path + 'seg_00021.m4s';
  vi.stubGlobal('location', { origin });
  configurePreparedOriginRangePlaylist(path + 'index.m3u8');
  const store = new HlsSegmentStore();
  const order: string[] = [];
  let releaseOwner!: (error: Error) => void;
  const ownerPending = new Promise<ArrayBuffer>((_resolve, reject) => { releaseOwner = reject; });
  const provide = vi.spyOn(store, 'provide').mockImplementation((_key, options) => {
    order.push('origin');
    assert.equal(options.allowOrigin, true);
    return Uint8Array.of(7).buffer;
  });
  class ForbiddenRawOrigin {
    load() { throw new Error('Expected coalesced store path'); }
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'peer', store, originLoader: ForbiddenRawOrigin as never,
    canLoadOrigin: () => true,
    preparedPlaybackReserve: () => ({ playheadSeconds: 2, bufferedThroughSeconds: 40 }),
    transport: {
      requestSegment: () => Promise.reject(new Error('expected due-tail remote path')),
      cooperativeOrigin: () => 'remote',
      async requestCachedSegment() {
        order.push('cache');
        throw new Error('Peer segment request timed out');
      },
      async requestCooperativeSegment(_request, _ordinal, signal, options) {
        order.push('owner');
        assert.equal(options?.skipCache, true);
        assert.equal(provide.mock.calls.length, 0);
        assert.equal(signal.aborted, false);
        return ownerPending;
      },
    },
  });
  const loader = new Loader({} as never);
  try {
    const done = new Promise<string>((resolve, reject) => {
      loader.load({ url, frag: { start: 40, duration: 2, sn: 21 } } as never, {} as never, {
        onSuccess: ({ data }) => resolve(new Uint8Array(data as ArrayBuffer)[0] === 7 ? 'origin' : 'peer'),
        onError: ({ text }) => reject(new Error(text)),
        onAbort: () => reject(new Error('aborted')),
        onTimeout: () => reject(new Error('timeout')),
      });
    });
    await Promise.resolve();
    assert.deepEqual(order, ['cache', 'owner']);
    assert.equal(provide.mock.calls.length, 0);
    releaseOwner(new Error('Prepared parity suspended'));
    assert.equal(await done, 'origin');
    assert.deepEqual(order, ['cache', 'owner', 'origin']);
    assert.equal(provide.mock.calls.length, 1);
  } finally {
    loader.destroy();
    configurePreparedOriginRangePlaylist(null);
    vi.unstubAllGlobals();
  }
});

test('fixed-seed shared forward prefetch selects earliest missing plus one successor only', () => {
  const frags = [
    { sn: 10, url: 'https://cdn.test/u10.m4s', start: 0, duration: 4 },
    { sn: 11, url: 'https://cdn.test/u11.m4s', start: 4, duration: 4 },
    { sn: 12, url: 'https://cdn.test/u12.m4s', start: 8, duration: 4 },
    { sn: 13, url: 'https://cdn.test/u13.m4s', start: 12, duration: 4 },
  ];
  const present = new Set([10]);
  const selected = selectFixedSeedSharedForwardPrefetchFragments(frags, {
    playheadSeconds: 2,
    bufferedThroughSeconds: 4,
    isPresent: fragment => present.has(fragment.sn),
  });
  assert.deepEqual(selected.map(fragment => fragment.sn), [11, 12]);
  assert.equal(PREPARED_OWNER_MAX_ACTIVE_ORIGIN_KEYS, 2);

  const onlyEarliest = selectFixedSeedSharedForwardPrefetchFragments(frags, {
    playheadSeconds: 2,
    bufferedThroughSeconds: 4,
    isPresent: fragment => fragment.sn !== 11,
  });
  assert.deepEqual(onlyEarliest.map(fragment => fragment.sn), [11]);
});

test('mutual prepared tip admission arms without fixedSeedSharedPrefetch; classic stays off', () => {
  assert.equal(shouldArmPreparedContiguousTipAdmission({
    fixedSeedSharedPrefetch: false,
    mutualPreparedSplitReady: false,
  }), false, 'default / classic sole-seed must not arm tip admission');
  assert.equal(shouldArmPreparedContiguousTipAdmission({
    fixedSeedSharedPrefetch: false,
    mutualPreparedSplitReady: true,
  }), true, 'mutual bare/block arms tip admission');
  assert.equal(shouldArmPreparedContiguousTipAdmission({
    fixedSeedSharedPrefetch: true,
    mutualPreparedSplitReady: false,
  }), true, 'fixed-seed shared prefetch path preserved');
  assert.equal(shouldArmPreparedContiguousTipAdmission({
    fixedSeedSharedPrefetch: true,
    mutualPreparedSplitReady: true,
  }), true);
});

test('prepared tip hole admission allows paused and skips reconnect null ownership', () => {
  const base = {
    tipAdmissionArmed: true,
    seeking: false,
    urlOpened: true,
    tipAdmissionInFlight: false,
  };
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: 'local', paused: true,
  }), true, 'paused cushion refill stays eligible');
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: 'remote', paused: false,
  }), true);
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: null, paused: false,
  }), false, 'reconnect / roster churn null ownership skips');
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: undefined, paused: true,
  }), false);
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: 'local', seeking: true,
  }), false);
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: 'local', urlOpened: false,
  }), false);
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    ...base, ownership: 'local', tipAdmissionInFlight: true,
  }), false);
  assert.equal(shouldAdmitPreparedContiguousTipHole({
    tipAdmissionArmed: false,
    seeking: false,
    urlOpened: true,
    tipAdmissionInFlight: false,
    ownership: 'local',
  }), false);
});

test('mutual block6 tip refill chains peer always; local only when reserve needs refill and idle', () => {
  // Remote completions stay eager (browser/browser 11977). Local chains only
  // while tip reserve is urgent and no remote demand / outbound queue waits —
  // blanket local yield starved web/web; always-local starved mixed (0.62).
  const urgent = { playheadSeconds: 10, bufferedThroughSeconds: 30 };
  const healthy = { playheadSeconds: 10, bufferedThroughSeconds: 60 };
  const idle = { pendingRemoteDemand: false, movieOutboundCongested: false };
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: true,
    completedOwnership: 'remote',
    reserve: healthy,
    pendingRemoteDemand: true,
    movieOutboundCongested: true,
  }), true, 'peer tip success always chains under mutual block6');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: true,
    completedOwnership: 'local',
    reserve: urgent,
    ...idle,
  }), true, 'local CDN tip chains when reserve needs refill and mesh is idle');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: true,
    completedOwnership: 'local',
    reserve: healthy,
    ...idle,
  }), false, 'local CDN tip yields when contiguous reserve is already healthy');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: true,
    completedOwnership: 'local',
    reserve: urgent,
    pendingRemoteDemand: true,
    movieOutboundCongested: false,
  }), false, 'local yields while admitted remote owner demand is waiting');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: true,
    completedOwnership: 'local',
    reserve: urgent,
    pendingRemoteDemand: false,
    movieOutboundCongested: true,
  }), false, 'local yields while queued movie outbound is congested');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: true,
    completedOwnership: 'local',
    reserve: null,
    ...idle,
  }), false, 'local without a known reserve sample does not chain');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    completedOwnership: 'remote',
    reserve: urgent,
    ...idle,
  }), false, 'non-block6 / not mutual keeps timer pacing');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    completedOwnership: 'local',
    reserve: urgent,
    ...idle,
  }), false);
});

test('fixed-seed tip refill chains remote always; local only when reserve needs refill and idle', () => {
  // 75060: sole-CDN web guest dipped to 26.4s while seed held 35.6s under
  // 2 Mbit UDP — fixed-seed tip stayed timer-paced after useful remote
  // completions while MSE ahead was still sparse. Mirror block-6 remote
  // cadence; keep local half-duplex yield gates.
  const urgent = { playheadSeconds: 10, bufferedThroughSeconds: 30 };
  const healthy = { playheadSeconds: 10, bufferedThroughSeconds: 60 };
  const idle = { pendingRemoteDemand: false, movieOutboundCongested: false };
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    fixedSeedSharedPrefetch: true,
    completedOwnership: 'remote',
    reserve: healthy,
    pendingRemoteDemand: true,
    movieOutboundCongested: true,
  }), true, 'fixed-seed remote tip success always chains');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    fixedSeedSharedPrefetch: true,
    completedOwnership: 'local',
    reserve: urgent,
    ...idle,
  }), true, 'fixed-seed local CDN tip chains when reserve needs refill and mesh is idle');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    fixedSeedSharedPrefetch: true,
    completedOwnership: 'local',
    reserve: healthy,
    ...idle,
  }), false, 'fixed-seed local yields when contiguous reserve is already healthy');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    fixedSeedSharedPrefetch: true,
    completedOwnership: 'local',
    reserve: urgent,
    pendingRemoteDemand: true,
    movieOutboundCongested: false,
  }), false, 'fixed-seed local yields while admitted remote owner demand is waiting');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    fixedSeedSharedPrefetch: true,
    completedOwnership: 'local',
    reserve: urgent,
    pendingRemoteDemand: false,
    movieOutboundCongested: true,
  }), false, 'fixed-seed local yields while queued movie outbound is congested');
  assert.equal(shouldChainPreparedContiguousTipRefill({
    mutualBlock6Ready: false,
    fixedSeedSharedPrefetch: false,
    completedOwnership: 'remote',
    reserve: urgent,
    ...idle,
  }), false, 'bare / classic without fixed-seed keeps timer pacing');
});

test('mutual block-v1:12 tip admission selects earliest hole regardless of local ownership', () => {
  // 89430-class: ownership was disjoint (no CDN dupes) but tip waits starved without
  // tip-hole admission under mutual balanced. Tip selector must not skip a remote
  // hole for a later local SN.
  const roster = ['seed-z', 'viewer-a'] as const;
  const blockEpoch = createPreparedSplitReadyEpoch({
    roomId: 'roomABCD',
    playbackMediaUrl: '/api/prepared-renditions/roomABCD/pkg_opaque/3/index.m3u8',
    renditionRevision: 3,
    ordinalBlock: true,
  })!;
  // Tip at SN 11 (still group0 / seed-z); SN 12 flips to viewer-a.
  const frags = [10, 11, 12, 13].map(sn => ({
    sn,
    url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
    start: sn * 2,
    duration: 2,
    cc: 0,
  }));
  const playheadSeconds = 10 * 2 + 0.5;
  const bufferedThroughSeconds = 10 * 2 + 2; // tip ends at 10; ahead << 45
  const present = new Set([10]);
  const tip = selectFixedSeedContiguousTipAdmissionFragment(frags, {
    playheadSeconds,
    bufferedThroughSeconds,
    isPresent: fragment => {
      const plan = resolvePreparedOrdinalOrigin({
        localId: 'viewer-a',
        signedInSocketIds: [...roster],
        ordinal: fragment.sn,
        readyEpoch: blockEpoch,
        readyPeerIds: ['seed-z'],
        mediaEligible: true,
      });
      return isFixedSeedSharedPrefetchFragmentHandled({
        ownership: plan?.role ?? null,
        canLoadOrigin: plan?.role === 'local',
        alreadyQueued: present.has(fragment.sn),
      });
    },
  });
  assert.equal(tip?.sn, 11);
  assert.equal(selectPreparedOrdinalOwner(roster, 11, blockEpoch), 'seed-z');
  assert.equal(
    resolvePreparedOrdinalOrigin({
      localId: 'viewer-a',
      signedInSocketIds: [...roster],
      ordinal: 11,
      readyEpoch: blockEpoch,
      readyPeerIds: ['seed-z'],
      mediaEligible: true,
    })?.role,
    'remote',
  );
  // Viewer must not skip 11 for local-owned 12.
  assert.equal(selectPreparedOrdinalOwner(roster, 12, blockEpoch), 'viewer-a');
});

test('mutual block-v1:6 tip admission selects earliest hole regardless of local ownership', () => {
  // Same eedc18f earliest-hole tip path as block-v1:12; shorter contiguous groups
  // (~12s at ~2s/frag) must still refuse to skip a remote tip for a later local SN.
  const roster = ['seed-z', 'viewer-a'] as const;
  const blockEpoch = createPreparedSplitReadyEpoch({
    roomId: 'roomABCD',
    playbackMediaUrl: '/api/prepared-renditions/roomABCD/pkg_opaque/3/index.m3u8',
    renditionRevision: 3,
    ordinalBlockShort: true,
  })!;
  // Tip at SN 5 (still group0 / seed-z); SN 6 flips to viewer-a.
  const frags = [4, 5, 6, 7].map(sn => ({
    sn,
    url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
    start: sn * 2,
    duration: 2,
    cc: 0,
  }));
  const playheadSeconds = 4 * 2 + 0.5;
  const bufferedThroughSeconds = 4 * 2 + 2; // tip ends at 4; ahead << 45
  assert.equal(FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS, 45);
  const present = new Set([4]);
  const tip = selectFixedSeedContiguousTipAdmissionFragment(frags, {
    playheadSeconds,
    bufferedThroughSeconds,
    isPresent: fragment => {
      const plan = resolvePreparedOrdinalOrigin({
        localId: 'viewer-a',
        signedInSocketIds: [...roster],
        ordinal: fragment.sn,
        readyEpoch: blockEpoch,
        readyPeerIds: ['seed-z'],
        mediaEligible: true,
      });
      return isFixedSeedSharedPrefetchFragmentHandled({
        ownership: plan?.role ?? null,
        canLoadOrigin: plan?.role === 'local',
        alreadyQueued: present.has(fragment.sn),
      });
    },
  });
  assert.equal(tip?.sn, 5);
  assert.equal(selectPreparedOrdinalOwner(roster, 5, blockEpoch), 'seed-z');
  assert.equal(
    resolvePreparedOrdinalOrigin({
      localId: 'viewer-a',
      signedInSocketIds: [...roster],
      ordinal: 5,
      readyEpoch: blockEpoch,
      readyPeerIds: ['seed-z'],
      mediaEligible: true,
    })?.role,
    'remote',
  );
  // Viewer must not skip 5 for local-owned 6.
  assert.equal(selectPreparedOrdinalOwner(roster, 6, blockEpoch), 'viewer-a');
});

test('short-block idle-slot arms one local block-head beyond 45 within 60 (43241 boundary)', () => {
  // r3 short-block reserve: seed CDN idled while tip sat in remote block-6;
  // next local head sn324 ≈ playhead+45 was gated out of ordinary ≤45 warm.
  assert.equal(SHORT_BLOCK_ORDINARY_WARM_HORIZON_SECONDS, 45);
  // Lexical roster: slot0=seed-z (even blocks), slot1=viewer-a (odd blocks).
  const roster = ['seed-z', 'viewer-a'] as const;
  const blockEpoch = createPreparedSplitReadyEpoch({
    roomId: 'roomABCD',
    playbackMediaUrl: '/api/prepared-renditions/roomABCD/pkg_opaque/3/index.m3u8',
    renditionRevision: 3,
    ordinalBlockShort: true,
  })!;
  assert.ok(blockEpoch.startsWith('block-v1:6:'));
  // Contiguous 2s frags: remote tip in 318–323, local head 324 beyond ordinary 45.
  const frags = [];
  for (let sn = 316; sn <= 326; sn++) {
    frags.push({
      sn,
      url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
      start: sn * 2,
      duration: 2,
      cc: 0,
    });
  }
  const playheadSeconds = 602.08;
  const bufferedThroughSeconds = playheadSeconds + 29.93; // tip ≈ 632; ahead ~30
  assert.equal(324 * 2, 648);
  assert.ok(648 > playheadSeconds + 45, 'local head beyond ordinary ≤45');
  assert.ok(648 <= playheadSeconds + 60, 'local head inside prepared 60s');
  assert.equal(selectPreparedOrdinalOwner(roster, 318, blockEpoch), 'viewer-a');
  assert.equal(selectPreparedOrdinalOwner(roster, 323, blockEpoch), 'viewer-a');
  assert.equal(selectPreparedOrdinalOwner(roster, 324, blockEpoch), 'seed-z');

  const ownershipOf = (sn: number) => {
    const plan = resolvePreparedOrdinalOrigin({
      localId: 'seed-z',
      signedInSocketIds: [...roster],
      ordinal: sn,
      readyEpoch: blockEpoch,
      readyPeerIds: ['viewer-a'],
      mediaEligible: true,
    });
    return plan?.role ?? null;
  };
  const present = new Set([316, 317]);
  assert.equal(ownershipOf(318), 'remote');
  assert.equal(ownershipOf(324), 'local');
  assert.equal(isFixedSeedContiguousTipAdmissionUrgent({
    playheadSeconds,
    bufferedThroughSeconds,
  }), true, 'ahead < 45 is tip-urgent — idle-slot must yield');

  // Urgent tip refuses speculative beyond-45 head (tip admission owns the wake).
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      playheadSeconds,
      bufferedThroughSeconds,
      forwardWindowSeconds: 60,
      blockSize: 6,
      ownershipOf,
      isLocalOwnedMissing: fragment => ownershipOf(fragment.sn) === 'local' && !present.has(fragment.sn),
      tipUrgent: true,
      pendingAdmittedOwnerFill: false,
      movieOutboundCongested: false,
      ordinaryLocalWarmCount: 0,
    }),
    null,
    'urgent tip yields',
  );

  // Eligible boundary: healthy ahead (≥45), remote tip, ordinary warm empty.
  // Tip still inside remote SN 323 (646–648); local head 324@648 is past ordinary 45.
  const tipBeforeHead = playheadSeconds + 45; // 647.08 — not tip-urgent, still remote
  assert.equal(isFixedSeedContiguousTipAdmissionUrgent({
    playheadSeconds,
    bufferedThroughSeconds: tipBeforeHead,
  }), false);
  assert.equal(ownershipOf(323), 'remote');
  const eligible = selectShortBlockIdleOriginBlockHeadCandidate(frags, {
    playheadSeconds,
    bufferedThroughSeconds: tipBeforeHead,
    forwardWindowSeconds: 60,
    blockSize: 6,
    ownershipOf,
    isLocalOwnedMissing: fragment => ownershipOf(fragment.sn) === 'local' && !present.has(fragment.sn),
    tipUrgent: false,
    pendingAdmittedOwnerFill: false,
    movieOutboundCongested: false,
    ordinaryLocalWarmCount: 0,
  });
  assert.equal(eligible?.sn, 324, 'arms exactly one local block-head beyond 45');
  assert.equal(ownershipOf(eligible!.sn), 'local');
  // Never dual past-hole warm: only the head, not 325.
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      playheadSeconds,
      bufferedThroughSeconds: tipBeforeHead,
      forwardWindowSeconds: 60,
      blockSize: 6,
      ownershipOf,
      isLocalOwnedMissing: fragment => ownershipOf(fragment.sn) === 'local' && !present.has(fragment.sn),
      tipUrgent: false,
      pendingAdmittedOwnerFill: false,
      movieOutboundCongested: false,
      ordinaryLocalWarmCount: 0,
    })?.sn,
    324,
  );
  // Ordinary ≤45 already holding a slot → no extra concurrent CDN.
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      playheadSeconds,
      bufferedThroughSeconds: tipBeforeHead,
      forwardWindowSeconds: 60,
      blockSize: 6,
      ownershipOf,
      isLocalOwnedMissing: fragment => ownershipOf(fragment.sn) === 'local' && !present.has(fragment.sn),
      tipUrgent: false,
      pendingAdmittedOwnerFill: false,
      movieOutboundCongested: false,
      ordinaryLocalWarmCount: 1,
    }),
    null,
    'ordinary warm occupies the idle slot',
  );
  // block-v1:12 must stay off this limb.
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      playheadSeconds,
      bufferedThroughSeconds: tipBeforeHead,
      forwardWindowSeconds: 60,
      blockSize: 12,
      ownershipOf,
      isLocalOwnedMissing: fragment => ownershipOf(fragment.sn) === 'local' && !present.has(fragment.sn),
      tipUrgent: false,
      pendingAdmittedOwnerFill: false,
      movieOutboundCongested: false,
      ordinaryLocalWarmCount: 0,
    }),
    null,
    'block-12 / fixed / legacy stay untouched',
  );
});

test('short-block idle-slot refuses movie egress congestion and pending admitted fill', () => {
  const roster = ['seed-z', 'viewer-a'] as const;
  const blockEpoch = createPreparedSplitReadyEpoch({
    roomId: 'roomABCD',
    playbackMediaUrl: '/api/prepared-renditions/roomABCD/pkg_opaque/3/index.m3u8',
    renditionRevision: 3,
    ordinalBlockShort: true,
  })!;
  const frags = [];
  for (let sn = 316; sn <= 326; sn++) {
    frags.push({
      sn,
      url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
      start: sn * 2,
      duration: 2,
      cc: 0,
    });
  }
  const playheadSeconds = 602.08;
  const tipBeforeHead = playheadSeconds + 45;
  const ownershipOf = (sn: number) => {
    const plan = resolvePreparedOrdinalOrigin({
      localId: 'seed-z',
      signedInSocketIds: [...roster],
      ordinal: sn,
      readyEpoch: blockEpoch,
      readyPeerIds: ['viewer-a'],
      mediaEligible: true,
    });
    return plan?.role ?? null;
  };
  const base = {
    playheadSeconds,
    bufferedThroughSeconds: tipBeforeHead,
    forwardWindowSeconds: 60,
    blockSize: 6 as const,
    ownershipOf,
    isLocalOwnedMissing: (fragment: { sn: number }) => (
      ownershipOf(fragment.sn) === 'local'
    ),
    tipUrgent: false,
    ordinaryLocalWarmCount: 0,
  };
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      ...base,
      pendingAdmittedOwnerFill: false,
      movieOutboundCongested: true,
    }),
    null,
    'movie egress congestion refuses speculative head',
  );
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      ...base,
      pendingAdmittedOwnerFill: true,
      movieOutboundCongested: false,
    }),
    null,
    'pending admitted owner fill refuses speculative head',
  );
  assert.equal(
    selectShortBlockIdleOriginBlockHeadCandidate(frags, {
      ...base,
      pendingAdmittedOwnerFill: false,
      movieOutboundCongested: false,
    })?.sn,
    324,
    'clear gates still arm the eligible head',
  );
});

test('fixed-seed contiguous tip admission is tip-only while ahead < 45s (19857 class)', () => {
  assert.equal(FIXED_SEED_CONTIGUOUS_TIP_AHEAD_SECONDS, 45);
  assert.equal(FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS, 5_000);
  // 19857-shaped playlist around the contiguous tip; 374 is the hole.
  const frags = [373, 374, 375, 376].map(sn => ({
    sn,
    url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
    start: sn * 2,
    duration: 2,
    cc: 0,
  }));
  const playheadSeconds = 373 * 2 + 0.5; // inside 373
  const bufferedThroughSeconds = playheadSeconds + 44; // urgent: ahead 44 < 45
  assert.equal(isFixedSeedContiguousTipAdmissionUrgent({
    playheadSeconds,
    bufferedThroughSeconds,
  }), true);
  // False present on 374 must not let successor win the urgent tip slot.
  const present = new Set([373, 375]);
  const tip = selectFixedSeedContiguousTipAdmissionFragment(frags, {
    playheadSeconds,
    bufferedThroughSeconds: 373 * 2 + 2, // contiguous tip ends at 373
    isPresent: fragment => present.has(fragment.sn),
  });
  assert.equal(tip?.sn, 374);
  assert.equal(
    selectFixedSeedContiguousTipAdmissionFragment(frags, {
      playheadSeconds,
      bufferedThroughSeconds: playheadSeconds + 45,
      isPresent: fragment => present.has(fragment.sn),
    }),
    null,
    'ahead >= 45 is not tip-urgent',
  );
});

test('fixed-seed tip admission ignores unresolved queued jobs as present (88295 mask)', () => {
  // Tip 390 hole must stay selectable when only a stale in-flight/queued marker
  // exists; ready-cache alreadyQueued alone may advance past the tip.
  const frags = [389, 390, 391].map(sn => ({
    sn,
    url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
    start: sn * 2,
    duration: 2,
    cc: 0,
  }));
  const playheadSeconds = 389 * 2 + 0.5;
  const bufferedThroughSeconds = 389 * 2 + 2;
  const readyCached = new Set([389]);
  const tip = selectFixedSeedContiguousTipAdmissionFragment(frags, {
    playheadSeconds,
    bufferedThroughSeconds,
    isPresent: fragment => isFixedSeedSharedPrefetchFragmentHandled({
      ownership: 'remote',
      canLoadOrigin: false,
      // Ready cache only — mirroring tip admission, not hasFragmentOrOriginJob.
      alreadyQueued: readyCached.has(fragment.sn),
    }),
  });
  assert.equal(tip?.sn, 390);
  assert.equal(
    isFixedSeedSharedPrefetchFragmentHandled({
      ownership: 'remote', canLoadOrigin: false, alreadyQueued: false,
    }),
    false,
    'unresolved remote tip stays eligible',
  );
  assert.equal(
    selectFixedSeedContiguousTipAdmissionFragment(frags, {
      playheadSeconds,
      bufferedThroughSeconds,
      isPresent: fragment => isFixedSeedSharedPrefetchFragmentHandled({
        ownership: 'remote',
        canLoadOrigin: false,
        alreadyQueued: fragment.sn === 389 || fragment.sn === 390,
      }),
    })?.sn,
    391,
    'ready-cache alreadyQueued advances past a resolved tip',
  );
});

test('fixed-seed remote-earliest warm returns empty when tip exceeds playhead+45 (19857 stall)', () => {
  // Documents why paused remote-earliest stopped after 374 while reserve stayed ~61s:
  // tip > playhead+forwardWindow ⇒ shared selector yields [] until ahead decays.
  const frags = [
    { sn: 374, url: 'https://cdn.test/seg_00374.m4s', start: 740, duration: 2, cc: 0 },
    { sn: 375, url: 'https://cdn.test/seg_00375.m4s', start: 742, duration: 2, cc: 0 },
    { sn: 376, url: 'https://cdn.test/seg_00376.m4s', start: 744, duration: 2, cc: 0 },
    { sn: 377, url: 'https://cdn.test/seg_00377.m4s', start: 746, duration: 2, cc: 0 },
  ];
  const playheadSeconds = 700;
  const bufferedThroughSeconds = 761; // ahead 61 > 45
  const warm = selectFixedSeedSharedForwardPrefetchFragments(frags, {
    playheadSeconds,
    bufferedThroughSeconds,
    forwardWindowSeconds: 45,
    isPresent: () => false,
  });
  assert.deepEqual(warm.map(fragment => fragment.sn), []);
  assert.equal(isFixedSeedContiguousTipAdmissionUrgent({
    playheadSeconds,
    bufferedThroughSeconds,
  }), false);
  // Once ahead drops under 45, tip-only admission targets the exact first hole.
  const urgentThrough = playheadSeconds + 44; // 744
  const tip = selectFixedSeedContiguousTipAdmissionFragment(frags, {
    playheadSeconds,
    bufferedThroughSeconds: urgentThrough,
    isPresent: fragment => fragment.start + fragment.duration <= urgentThrough + 0.45,
  });
  assert.equal(tip?.sn, 376);
});

test('fixed-seed shared prefetch never preempts an active useful body; waitlist keeps ordinal priority', async () => {
  const store = new HlsSegmentStore({ nowMs: () => 1_000, fixedSeedSharedPrefetch: true });
  assert.equal(store.isFixedSeedSharedPrefetch(), true);
  const items = [10, 11, 12].map(sn => {
    const url = `https://cdn.test/segment-${sn}.m4s`;
    return {
      key: createHlsSegmentKey({ url }),
      url,
      mediaStartSeconds: sn * 4,
      mediaDurationSeconds: 4,
      mediaOrdinal: sn,
    };
  });
  for (const item of items) store.register(item);
  const origin = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
    if (init?.signal?.aborted) { onAbort(); return; }
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  }));
  const opts = (signal: AbortSignal, extra: {
    ownerDemandDeadlineAt?: number;
    ownerDemandLocal?: boolean;
  } = {}) => ({
    signal,
    allowOrigin: true as const,
    onPending() {},
    ...extra,
  });

  const lateA = new AbortController();
  const lateB = new AbortController();
  const early = new AbortController();
  const pLateA = store.provide(items[1]!.key, {
    ...opts(lateA.signal, { ownerDemandDeadlineAt: 5_000, ownerDemandLocal: true }),
  }, origin) as Promise<ArrayBuffer>;
  const pLateB = store.provide(items[2]!.key, {
    ...opts(lateB.signal, { ownerDemandDeadlineAt: 6_000, ownerDemandLocal: false }),
  }, origin) as Promise<ArrayBuffer>;
  assert.equal(origin.mock.calls.length, 2);
  assert.equal(store.admittedOriginExactKeyCount(), 2);
  assert.equal(store.waitingOriginExactKeyCount(), 0);

  // Earlier ordinal must waitlist — never abort the useful in-flight bodies.
  const pEarly = store.provide(items[0]!.key, {
    ...opts(early.signal, { ownerDemandDeadlineAt: 9_000, ownerDemandLocal: true }),
  }, origin) as Promise<ArrayBuffer>;
  assert.ok(pEarly);
  assert.equal(store.waitingOriginExactKeyCount(), 1);
  assert.equal(store.admittedOriginExactKeyCount(), 3);
  assert.equal(origin.mock.calls.length, 2, 'active bodies keep their CDN flights');

  // Same-key coalesce onto the waitlisted earliest hole.
  const join = new AbortController();
  const pJoin = store.provide(items[0]!.key, {
    ...opts(join.signal, { ownerDemandDeadlineAt: 8_500, ownerDemandLocal: false }),
  }, origin) as Promise<ArrayBuffer>;
  assert.ok(pJoin);
  assert.equal(store.waitingOriginExactKeyCount(), 1);
  assert.equal(origin.mock.calls.length, 2);

  const droppedLateA = assert.rejects(pLateA, { name: 'AbortError' });
  lateA.abort();
  await new Promise(r => setTimeout(r, 0));
  await droppedLateA;
  assert.equal(origin.mock.calls.length, 3);
  assert.ok(String(origin.mock.calls[2]![0]).includes('segment-10'), 'waitlist promotes earliest ordinal');

  for (const ctl of [lateB, early, join]) ctl.abort();
  await Promise.all([
    assert.rejects(pLateB, { name: 'AbortError' }),
    assert.rejects(pEarly, { name: 'AbortError' }),
    assert.rejects(pJoin, { name: 'AbortError' }),
  ]);
});

test('fixed-seed shared prefetch keeps dual origin under remote deadline pressure', async () => {
  const store = new HlsSegmentStore({ nowMs: () => 1_000, fixedSeedSharedPrefetch: true });
  const items = [20, 21, 22].map(sn => {
    const url = `https://cdn.test/segment-${sn}.m4s`;
    return {
      key: createHlsSegmentKey({ url }),
      url,
      mediaStartSeconds: sn * 4,
      mediaDurationSeconds: 4,
      mediaOrdinal: sn,
    };
  });
  for (const item of items) store.register(item);
  const origin = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
    if (init?.signal?.aborted) { onAbort(); return; }
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  }));
  const warmA = new AbortController();
  const warmB = new AbortController();
  const peer = new AbortController();
  // Warm uses the shared tip budget so dual-full peer fills can waitlist without
  // inventing a separate timeout or collapsing dual capacity.
  const pWarmA = store.provide(
    items[0]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: warmA.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  const pWarmB = store.provide(
    items[1]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: warmB.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  assert.equal(origin.mock.calls.length, 2);

  // Remote deadline must not collapse to a single flight or abort warm bodies.
  const pPeer = store.provide(items[2]!.key, {
    signal: peer.signal,
    allowOrigin: true,
    onPending() {},
    ownerDemandDeadlineAt: 9_000,
    ownerDemandLocal: false,
  }, origin) as Promise<ArrayBuffer>;
  assert.ok(pPeer);
  assert.equal(store.waitingOriginExactKeyCount(), 1);
  assert.equal(store.admittedOriginExactKeyCount(), 3);
  assert.equal(origin.mock.calls.length, 2);

  for (const ctl of [warmA, warmB, peer]) ctl.abort();
  await Promise.all([
    assert.rejects(pWarmA, { name: 'AbortError' }),
    assert.rejects(pWarmB, { name: 'AbortError' }),
    assert.rejects(pPeer, { name: 'AbortError' }),
  ]);
});

test('fixed-seed local tip/warm demand options reuse tip budget and preferLocal only for tip', () => {
  const tipCtl = new AbortController();
  const warmCtl = new AbortController();
  const tip = fixedSeedLocalOriginDemandProvideOptions({
    signal: tipCtl.signal,
    kind: 'tip',
    nowMs: () => 10_000,
  });
  const warm = fixedSeedLocalOriginDemandProvideOptions({
    signal: warmCtl.signal,
    kind: 'warm',
    nowMs: () => 10_000,
  });
  assert.equal(tip.allowOrigin, true);
  assert.equal(tip.ownerDemandLocal, true);
  assert.equal(tip.ownerDemandDeadlineAt, 10_000 + FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS);
  assert.equal(warm.allowOrigin, true);
  assert.equal(warm.ownerDemandLocal, false);
  assert.equal(warm.ownerDemandDeadlineAt, 10_000 + FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS);
});

test('fixed-seed tip and warm waitlist when dual origin is full instead of bouncing null', async () => {
  const store = new HlsSegmentStore({ nowMs: () => 1_000, fixedSeedSharedPrefetch: true });
  const items = [30, 31, 32, 33].map(sn => {
    const url = `https://cdn.test/segment-${sn}.m4s`;
    return {
      key: createHlsSegmentKey({ url }),
      url,
      mediaStartSeconds: sn * 4,
      mediaDurationSeconds: 4,
      mediaOrdinal: sn,
    };
  });
  for (const item of items) store.register(item);
  const origin = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
    if (init?.signal?.aborted) { onAbort(); return; }
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  }));

  const activeA = new AbortController();
  const activeB = new AbortController();
  const tip = new AbortController();
  const warm = new AbortController();
  const pActiveA = store.provide(
    items[2]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: activeA.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  const pActiveB = store.provide(
    items[3]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: activeB.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  assert.equal(origin.mock.calls.length, 2);
  assert.equal(store.waitingOriginExactKeyCount(), 0);

  // Deadline-less provide still bounces when dual-full (baseline contract).
  assert.equal(store.provide(items[0]!.key, {
    signal: tip.signal, allowOrigin: true, onPending() {},
  }, origin), null);

  const pTip = store.provide(
    items[0]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: tip.signal, kind: 'tip', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  assert.ok(pTip);
  assert.equal(store.waitingOriginExactKeyCount(), 1);
  assert.equal(origin.mock.calls.length, 2, 'tip waitlists without aborting active warm');

  const pWarm = store.provide(
    items[1]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: warm.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  assert.ok(pWarm);
  assert.equal(store.waitingOriginExactKeyCount(), 2);
  assert.equal(store.admittedOriginExactKeyCount(), 4);

  for (const ctl of [activeA, activeB, tip, warm]) ctl.abort();
  await Promise.all([
    assert.rejects(pActiveA, { name: 'AbortError' }),
    assert.rejects(pActiveB, { name: 'AbortError' }),
    assert.rejects(pTip, { name: 'AbortError' }),
    assert.rejects(pWarm, { name: 'AbortError' }),
  ]);
});

test('fixed-seed shared origin queue promotes earlier peer tip before later local warm', async () => {
  const store = new HlsSegmentStore({ nowMs: () => 1_000, fixedSeedSharedPrefetch: true });
  const items = [40, 41, 42, 43].map(sn => {
    const url = `https://cdn.test/segment-${sn}.m4s`;
    return {
      key: createHlsSegmentKey({ url }),
      url,
      mediaStartSeconds: sn * 4,
      mediaDurationSeconds: 4,
      mediaOrdinal: sn,
    };
  });
  for (const item of items) store.register(item);
  const origin = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
    if (init?.signal?.aborted) { onAbort(); return; }
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  }));

  const activeA = new AbortController();
  const activeB = new AbortController();
  const peerTip = new AbortController();
  const localWarm = new AbortController();
  const pActiveA = store.provide(
    items[2]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: activeA.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  const pActiveB = store.provide(
    items[3]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: activeB.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  assert.equal(origin.mock.calls.length, 2);

  // Later warm and earlier peer tip both waitlist; drain promotes earliest ordinal.
  const pWarm = store.provide(
    items[1]!.key,
    fixedSeedLocalOriginDemandProvideOptions({ signal: localWarm.signal, kind: 'warm', nowMs: () => 1_000 }),
    origin,
  ) as Promise<ArrayBuffer>;
  assert.equal(store.waitingOriginExactKeyCount(), 1);

  const pPeer = store.provide(items[0]!.key, {
    signal: peerTip.signal,
    allowOrigin: true,
    onPending() {},
    ownerDemandDeadlineAt: 1_000 + FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS,
    ownerDemandLocal: false,
  }, origin) as Promise<ArrayBuffer>;
  assert.ok(pPeer);
  assert.equal(store.waitingOriginExactKeyCount(), 2);

  const droppedWarm = assert.rejects(pActiveA, { name: 'AbortError' });
  activeA.abort();
  await new Promise(r => setTimeout(r, 0));
  await droppedWarm;
  assert.equal(origin.mock.calls.length, 3);
  assert.ok(
    String(origin.mock.calls[2]![0]).includes('segment-40'),
    'earlier peer tip promotes before later local warm',
  );

  for (const ctl of [activeB, peerTip, localWarm]) ctl.abort();
  await Promise.all([
    assert.rejects(pActiveB, { name: 'AbortError' }),
    assert.rejects(pPeer, { name: 'AbortError' }),
    assert.rejects(pWarm, { name: 'AbortError' }),
  ]);
});

test('fixed-seed remote-owner shared prefetch selects earliest missing gap plus successor', () => {
  // Contiguous buffer through 400; hole starts at 401 (90715-class omission).
  const frags = [400, 401, 402, 403].map(sn => ({
    sn,
    url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
    start: sn * 2,
    duration: 2,
    cc: 0,
  }));
  const queued = new Set<number>([400]);
  const selected = selectFixedSeedSharedForwardPrefetchFragments(frags, {
    playheadSeconds: 790,
    bufferedThroughSeconds: 802, // end of ordinal 400
    isPresent: fragment => isFixedSeedSharedPrefetchFragmentHandled({
      ownership: 'remote',
      canLoadOrigin: false, // remote path must not require viewer CDN
      alreadyQueued: queued.has(fragment.sn),
    }),
  });
  assert.deepEqual(selected.map(fragment => fragment.sn), [401, 402]);
  assert.equal(isFixedSeedSharedPrefetchFragmentHandled({
    ownership: 'remote', canLoadOrigin: false, alreadyQueued: false,
  }), false);
  assert.equal(isFixedSeedSharedPrefetchFragmentHandled({
    ownership: null, canLoadOrigin: true, alreadyQueued: false,
  }), true);
  assert.equal(isFixedSeedSharedPrefetchFragmentHandled({
    ownership: 'local', canLoadOrigin: false, alreadyQueued: false,
  }), true);
});

test('fixed-seed remote-owner warm arms allowOrigin and coalesces with playback', async () => {
  const store = new HlsSegmentStore({ fixedSeedSharedPrefetch: true });
  const frags = [400, 401, 402].map(sn => ({
    sn,
    url: `https://cdn.test/seg_${String(sn).padStart(5, '0')}.m4s`,
    start: sn * 2,
    duration: 2,
    cc: 0,
  }));
  const selected = selectFixedSeedSharedForwardPrefetchFragments(frags, {
    playheadSeconds: 790,
    bufferedThroughSeconds: 802,
    isPresent: fragment => fragment.sn === 400,
  });
  assert.deepEqual(selected.map(fragment => fragment.sn), [401, 402]);

  const request401 = createHlsSegmentRequest({ url: selected[0]!.url });
  const request402 = createHlsSegmentRequest({ url: selected[1]!.url });
  let releaseOwner!: (value: ArrayBuffer) => void;
  const ownerPending = new Promise<ArrayBuffer>(resolve => { releaseOwner = resolve; });
  const cooperativeCalls: Array<{ ordinal: number; cacheOnly?: boolean; skipCache?: boolean }> = [];
  const transport = {
    cooperativeOrigin: () => 'remote' as const,
    requestSegment: async () => {
      throw new Error('viewer Direct must not run while remote owner is healthy');
    },
    async requestCooperativeSegment(
      _req: ReturnType<typeof createHlsSegmentRequest>,
      ordinal: number,
      _signal: AbortSignal,
      options?: { cacheOnly?: boolean; skipCache?: boolean },
    ) {
      cooperativeCalls.push({
        ordinal,
        ...(options?.cacheOnly ? { cacheOnly: true } : {}),
        ...(options?.skipCache ? { skipCache: true } : {}),
      });
      if (ordinal === 401) return ownerPending;
      return Uint8Array.from([0xb2]).buffer;
    },
  };

  const warm = new AbortController();
  const warm401 = store.acquirePeer(
    request401.key,
    warm.signal,
    signal => fetchFixedSeedSharedRemoteOwnerPrefetch(transport, request401, 401, signal),
  );
  // Playback joins the same in-flight remote-owner key (no second cooperative call).
  const playback = new AbortController();
  const play401 = store.acquirePeer(
    request401.key,
    playback.signal,
    signal => fetchFixedSeedSharedRemoteOwnerPrefetch(transport, request401, 401, signal),
  );
  assert.equal(store.hasPeerJob(request401.key), true);
  assert.equal(cooperativeCalls.length, 1);
  assert.deepEqual(cooperativeCalls[0], { ordinal: 401 });

  const warm402 = store.acquirePeer(
    request402.key,
    warm.signal,
    signal => fetchFixedSeedSharedRemoteOwnerPrefetch(transport, request402, 402, signal),
  );

  const body401 = Uint8Array.from([0xb1]).buffer;
  releaseOwner(body401);
  const [fromWarm, fromPlay, from402] = await Promise.all([warm401, play401, warm402]);
  assert.equal(new Uint8Array(fromWarm)[0], 0xb1);
  assert.equal(new Uint8Array(fromPlay)[0], 0xb1);
  assert.equal(new Uint8Array(from402)[0], 0xb2);
  assert.equal(cooperativeCalls.length, 2);
  assert.ok(cooperativeCalls.every(call => call.cacheOnly !== true && call.skipCache !== true));
  assert.equal(store.hasPeerJob(request401.key), false);
});

test('fixed-seed remote plan still live blocks follower Direct after owner miss', async () => {
  const store = new HlsSegmentStore({ fixedSeedSharedPrefetch: true });
  const url = 'https://cdn.test/seg_00410.m4s';
  const request = createHlsSegmentRequest({ url });
  let originLoads = 0;
  class CountingOrigin {
    load() {
      originLoads += 1;
      throw new Error('follower Direct must not open while remote plan is live');
    }
    abort() {}
    destroy() {}
  }
  const transport = {
    cooperativeOrigin: () => 'remote' as const,
    requestSegment: async () => {
      throw new Error('ordinary requestSegment must not run');
    },
    requestCooperativeSegment: async () => {
      throw new Error('Prepared remote owner timed out');
    },
  };
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: CountingOrigin as never,
    canLoadOrigin: () => true,
    transport,
  });
  const loader = new LoaderClass({} as never);
  const error = await new Promise<{ text: string }>((resolve, reject) => {
    loader.load({
      url,
      frag: { start: 820, duration: 2, sn: 410 },
      responseType: 'arraybuffer',
    } as never, { timeout: 5_000, loadPolicy: { maxLoadTimeMs: 5_000 } } as never, {
      onSuccess: () => reject(new Error('expected owner-miss error')),
      onError: (err: { text: string }) => resolve(err),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });
  assert.match(error.text, /remote owner unavailable while plan live/i);
  assert.equal(originLoads, 0);
  loader.destroy();
});

test('prepared plan null after lease retire still allows ordinary Direct recovery', async () => {
  const store = new HlsSegmentStore();
  const url = 'https://cdn.test/seg_00411.m4s';
  let originLoads = 0;
  class RecoverOrigin {
    load(
      context: unknown,
      _config: unknown,
      callbacks: {
        onSuccess: (
          response: { url: string; data: ArrayBuffer; code?: number },
          stats: unknown,
          successContext: unknown,
          networkDetails: unknown,
        ) => void;
      },
    ) {
      originLoads += 1;
      // Pass the loader context through — createHlsSegmentRequest needs url/frag.
      callbacks.onSuccess(
        { url, data: Uint8Array.from([0x11]).buffer, code: 200 },
        { loading: { start: 0, first: 1, end: 1 } },
        context,
        null,
      );
    }
    abort() {}
    destroy() {}
  }
  const transport = {
    cooperativeOrigin: () => null,
    requestSegment: async () => {
      throw new Error('peer miss after lease retire');
    },
  };
  const LoaderClass = createPeerHlsFragmentLoader({
    mode: 'peer',
    store,
    originLoader: RecoverOrigin as never,
    canLoadOrigin: () => true,
    transport,
  });
  const loader = new LoaderClass({} as never);
  const data = await new Promise<ArrayBuffer>((resolve, reject) => {
    loader.load({
      url,
      frag: { start: 822, duration: 2, sn: 411 },
      responseType: 'arraybuffer',
    } as never, { timeout: 5_000, loadPolicy: { maxLoadTimeMs: 5_000 } } as never, {
      onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
      onError: (err: { text: string }) => reject(new Error(err.text)),
      onTimeout: () => reject(new Error('timeout')),
      onAbort: () => reject(new Error('aborted')),
    } as never);
  });
  assert.equal(originLoads, 1);
  assert.equal(new Uint8Array(data)[0], 0x11);
  loader.destroy();
});
