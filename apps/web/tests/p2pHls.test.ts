import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { segmentQueryHash } from '../src/media/segmentQueryHash';
import {
  selectMovieOrigin,
  createHlsSegmentKey,
  createHlsPlaylistKey,
  createPeerHlsFragmentLoader,
  createPublishingHlsPlaylistLoader,
  HlsSegmentStore,
  type CachedHlsSegment,
} from '../src/media/p2pHls.ts';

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
