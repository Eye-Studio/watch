import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  createHlsSegmentKey,
  createPeerHlsFragmentLoader,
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

test('segment keys ignore auth query and preserve byte ranges', () => {
  assert.equal(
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
