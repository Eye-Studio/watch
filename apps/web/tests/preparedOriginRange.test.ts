import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PREPARED_ORIGIN_RANGE_COOLDOWN_MS,
  PREPARED_ORIGIN_RANGE_MAX_BYTES,
  PREPARED_ORIGIN_RANGE_SIZE,
  configurePreparedOriginRangePlaylist,
  fetchPreparedOriginByRanges,
  getConfiguredPreparedOriginRangePlaylist,
  isPreparedOriginRangeAuthError,
  isPreparedOriginRangeUnsupportedError,
  isQualifiedPreparedOriginRangeUrl,
  notePreparedOriginRangeUnsupported,
  resetPreparedOriginRangeStateForTests,
} from '../src/media/preparedOriginRange';
import { HlsSegmentStore, createHlsSegmentKey, createPeerHlsFragmentLoader } from '../src/media/p2pHls';

const ORIGIN = 'https://watch.net.ru';
const ROOM = 'Ab12-_xy';
const PKG = 'pkg_opaque_1';
const VER = '3';
const PLAYLIST = `${ORIGIN}/api/prepared-renditions/${ROOM}/${PKG}/${VER}/index.m3u8`;
const SEG = (n: number) =>
  `${ORIGIN}/api/prepared-renditions/${ROOM}/${PKG}/${VER}/seg_${String(n).padStart(5, '0')}.m4s`;

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  resetPreparedOriginRangeStateForTests();
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: ORIGIN, href: `${ORIGIN}/room` },
  });
});

afterEach(() => {
  resetPreparedOriginRangeStateForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function strongEtag(label: string): string {
  return `"${label.replace(/[^!#-~\x80-\xff]/g, 'x')}"`;
}

function rangeResponse(
  body: Uint8Array,
  start: number,
  total: number,
  etag: string,
  extra: { status?: number; etagHeader?: string | null; contentRange?: string | null } = {},
): Response {
  const end = start + body.byteLength - 1;
  const headers = new Headers();
  if (extra.contentRange !== null) {
    headers.set('Content-Range', extra.contentRange ?? `bytes ${start}-${end}/${total}`);
  }
  headers.set('Content-Length', String(body.byteLength));
  if (extra.etagHeader !== null) {
    headers.set('ETag', extra.etagHeader ?? etag);
  }
  return new Response(body, {
    status: extra.status ?? 206,
    headers,
  });
}

describe('prepared origin range eligibility', () => {
  it('qualifies only full same-origin seg_NNNNN.m4s siblings of the configured index', () => {
    configurePreparedOriginRangePlaylist(PLAYLIST);
    expect(getConfiguredPreparedOriginRangePlaylist()).toBe(PLAYLIST);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(0))).toBe(true);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(12))).toBe(true);

    expect(isQualifiedPreparedOriginRangeUrl(`${ORIGIN}/api/prepared-renditions/${ROOM}/${PKG}/${VER}/init.mp4`)).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(PLAYLIST)).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(`${ORIGIN}/api/prepared-renditions/${ROOM}/${PKG}/${VER}/manifest.json`)).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(0), 0, 1024)).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(0), 0, 0, { isInitializationSegment: true })).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl('https://cdn.example/seg_00000.m4s')).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(`${ORIGIN}/other/seg_00000.m4s`)).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(
      `${ORIGIN}/api/prepared-renditions/otherRoom/${PKG}/${VER}/seg_00000.m4s`,
    )).toBe(false);
  });

  it('clears eligibility when playlist binding changes or resets', () => {
    configurePreparedOriginRangePlaylist(PLAYLIST);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(1))).toBe(true);
    configurePreparedOriginRangePlaylist(null);
    expect(getConfiguredPreparedOriginRangePlaylist()).toBeNull();
    expect(isQualifiedPreparedOriginRangeUrl(SEG(1))).toBe(false);

    configurePreparedOriginRangePlaylist(PLAYLIST);
    const other = `${ORIGIN}/api/prepared-renditions/${ROOM}/pkg_other/1/index.m3u8`;
    configurePreparedOriginRangePlaylist(other);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(1))).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(
      `${ORIGIN}/api/prepared-renditions/${ROOM}/pkg_other/1/seg_00000.m4s`,
    )).toBe(true);
  });

  it('rejects lab / arbitrary playlist forms for configuration', () => {
    configurePreparedOriginRangePlaylist('http://127.0.0.1:54777/qa-media/index.m3u8');
    expect(getConfiguredPreparedOriginRangePlaylist()).toBeNull();
    configurePreparedOriginRangePlaylist(`${ORIGIN}/protected/prepared/pkg/1/index.m3u8`);
    expect(getConfiguredPreparedOriginRangePlaylist()).toBeNull();
  });
});

describe('prepared origin range fetch', () => {
  beforeEach(() => configurePreparedOriginRangePlaylist(PLAYLIST));

  it('assembles sequential verified 64KiB slices with If-Range and credentials', async () => {
    const total = PREPARED_ORIGIN_RANGE_SIZE + 17;
    const bytes = Uint8Array.from({ length: total }, (_, i) => (i * 13) & 255);
    const etag = strongEtag('abc123');
    const calls: Array<{ range?: string | null; ifRange?: string | null; cred?: RequestCredentials; redirect?: RequestRedirect }> = [];
    const fetchOrigin = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        range: headers.get('Range'),
        ifRange: headers.get('If-Range'),
        cred: init?.credentials,
        redirect: init?.redirect,
      });
      const match = /^bytes=(\d+)-(\d+)$/.exec(headers.get('Range') ?? '');
      assert.ok(match);
      const start = Number(match[1]);
      const end = Number(match[2]);
      return rangeResponse(bytes.subarray(start, end + 1), start, total, etag);
    });

    const data = await fetchPreparedOriginByRanges(SEG(0), new AbortController().signal, fetchOrigin);
    expect(new Uint8Array(data)).toEqual(bytes);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      range: `bytes=0-${PREPARED_ORIGIN_RANGE_SIZE - 1}`,
      ifRange: null,
      cred: 'same-origin',
      redirect: 'error',
    });
    expect(calls[1]).toMatchObject({
      range: `bytes=${PREPARED_ORIGIN_RANGE_SIZE}-${total - 1}`,
      ifRange: etag,
      cred: 'same-origin',
      redirect: 'error',
    });
  });

  it('rejects auth denied without treating it as unsupported', async () => {
    const fetchOrigin = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
    await expect(fetchPreparedOriginByRanges(SEG(0), new AbortController().signal, fetchOrigin))
      .rejects.toSatisfy((error: unknown) => isPreparedOriginRangeAuthError(error) && error.status === 401);
  });

  it('rejects weak or missing ETag as unsupported', async () => {
    const body = Uint8Array.of(1, 2, 3);
    await expect(fetchPreparedOriginByRanges(SEG(0), new AbortController().signal, async () =>
      rangeResponse(body, 0, 3, '"ok"', { etagHeader: 'W/"weak"' }))).rejects.toSatisfy(isPreparedOriginRangeUnsupportedError);

    await expect(fetchPreparedOriginByRanges(SEG(0), new AbortController().signal, async () =>
      rangeResponse(body, 0, 3, '"ok"', { etagHeader: null }))).rejects.toSatisfy(isPreparedOriginRangeUnsupportedError);
  });

  it('aborts without completing further slices', async () => {
    const controller = new AbortController();
    const total = PREPARED_ORIGIN_RANGE_SIZE * 2;
    const etag = strongEtag('etag');
    let slices = 0;
    const fetchOrigin = vi.fn<typeof fetch>(async (_url, init) => {
      slices += 1;
      if (slices === 1) {
        queueMicrotask(() => controller.abort());
        return rangeResponse(
          new Uint8Array(PREPARED_ORIGIN_RANGE_SIZE),
          0,
          total,
          etag,
        );
      }
      throw new Error(`unexpected slice ${slices}, signal=${init?.signal?.aborted}`);
    });
    await expect(fetchPreparedOriginByRanges(SEG(0), controller.signal, fetchOrigin))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(slices).toBe(1);
  });

  it('caps reconstruction at 512KiB', async () => {
    const tooLarge = PREPARED_ORIGIN_RANGE_MAX_BYTES + 1;
    await expect(fetchPreparedOriginByRanges(SEG(0), new AbortController().signal, async () =>
      rangeResponse(
        new Uint8Array(PREPARED_ORIGIN_RANGE_SIZE),
        0,
        tooLarge,
        strongEtag('big'),
      ))).rejects.toSatisfy(isPreparedOriginRangeUnsupportedError);
  });
});

describe('cooldown and store / loader wiring', () => {
  it('cools the package for 30s so later fragments skip ranges', () => {
    configurePreparedOriginRangePlaylist(PLAYLIST);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(0))).toBe(true);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    notePreparedOriginRangeUnsupported(SEG(0), 1_000);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(1))).toBe(false);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(1))).toBe(false);
    // After cooldown elapses, qualification returns.
    clock.mockReturnValue(1_000 + PREPARED_ORIGIN_RANGE_COOLDOWN_MS + 1);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(2))).toBe(true);
  });

  it('provide falls back once on unsupported ETag then uses ordinary HTTP', async () => {
    configurePreparedOriginRangePlaylist(PLAYLIST);
    const store = new HlsSegmentStore();
    store.configurePreparedOriginRanges(PLAYLIST);
    const url = SEG(0);
    const key = createHlsSegmentKey({ url });
    store.register({
      key, url, mediaStartSeconds: 0, mediaDurationSeconds: 6,
    });

    let rangeAttempts = 0;
    let ordinary = 0;
    const fetchOrigin = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.has('Range')) {
        rangeAttempts += 1;
        return rangeResponse(Uint8Array.of(9, 9, 9), 0, 3, '"x"', { etagHeader: 'W/"nope"' });
      }
      ordinary += 1;
      return new Response(Uint8Array.of(4, 5, 6), { status: 200 });
    });

    const data = await store.provide(key, {
      allowOrigin: true,
      signal: new AbortController().signal,
      onPending() {},
    }, fetchOrigin) as ArrayBuffer;
    expect(new Uint8Array(data)).toEqual(Uint8Array.of(4, 5, 6));
    expect(rangeAttempts).toBe(1);
    expect(ordinary).toBe(1);
    expect(isQualifiedPreparedOriginRangeUrl(SEG(1))).toBe(false);

    const url2 = SEG(1);
    const key2 = createHlsSegmentKey({ url: url2 });
    store.register({ key: key2, url: url2, mediaStartSeconds: 6, mediaDurationSeconds: 6 });
    await store.provide(key2, {
      allowOrigin: true,
      signal: new AbortController().signal,
      onPending() {},
    }, fetchOrigin);
    expect(rangeAttempts).toBe(1);
    expect(ordinary).toBe(2);
  });

  it('provide does not fall through on auth denied', async () => {
    configurePreparedOriginRangePlaylist(PLAYLIST);
    const store = new HlsSegmentStore();
    store.configurePreparedOriginRanges(PLAYLIST);
    const url = SEG(0);
    const key = createHlsSegmentKey({ url });
    store.register({ key, url, mediaStartSeconds: 0, mediaDurationSeconds: 6 });
    let ordinary = 0;
    const fetchOrigin = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.has('Range')) return new Response(null, { status: 403 });
      ordinary += 1;
      return new Response(Uint8Array.of(1), { status: 200 });
    });
    await expect(store.provide(key, {
      allowOrigin: true,
      signal: new AbortController().signal,
      onPending() {},
    }, fetchOrigin)).rejects.toSatisfy(isPreparedOriginRangeAuthError);
    expect(ordinary).toBe(0);
  });

  it('loadRawOrigin uses ranges then one ordinary fallback; abort skips fallback', async () => {
    configurePreparedOriginRangePlaylist(PLAYLIST);
    const store = new HlsSegmentStore();
    store.configurePreparedOriginRanges(PLAYLIST);
    let ordinaryLoads = 0;
    class OriginLoader {
      load(
        context: { url: string },
        _config: unknown,
        callbacks: { onSuccess: (...args: unknown[]) => void },
      ) {
        ordinaryLoads += 1;
        callbacks.onSuccess(
          { url: context.url, data: Uint8Array.of(7, 8).buffer, code: 200 },
          { loading: { start: 0, first: 1, end: 1 } },
          context,
          null,
        );
      }
      abort() {}
      destroy() {}
    }

    const badEtagFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      rangeResponse(Uint8Array.of(1, 2, 3), 0, 3, '"x"', { etagHeader: 'W/"w"' }));

    const Loader = createPeerHlsFragmentLoader({
      mode: 'seed',
      store,
      originLoader: OriginLoader as never,
      transport: { requestSegment: async () => { throw new Error('unused'); } },
    });
    const loader = new Loader({} as never);
    const url = SEG(0);
    const ok = await new Promise<ArrayBuffer>((resolve, reject) => {
      loader.load({
        url, frag: { start: 0, duration: 2, sn: 0 }, responseType: 'arraybuffer',
      } as never, { timeout: 6000, loadPolicy: { maxLoadTimeMs: 6000 } } as never, {
        onSuccess: (response: { data: ArrayBuffer }) => resolve(response.data),
        onError: reject,
        onTimeout: () => reject(new Error('timeout')),
      } as never);
    });
    expect(new Uint8Array(ok)).toEqual(Uint8Array.of(7, 8));
    expect(ordinaryLoads).toBe(1);
    badEtagFetch.mockRestore();
    loader.destroy();

    // Abort path: cancelled range must not begin ordinary fallback.
    resetPreparedOriginRangeStateForTests();
    configurePreparedOriginRangePlaylist(PLAYLIST);
    ordinaryLoads = 0;
    const hanging = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        }, { once: true });
      }),
    );
    const loader2 = new (createPeerHlsFragmentLoader({
      mode: 'seed',
      store: new HlsSegmentStore(),
      originLoader: OriginLoader as never,
      transport: { requestSegment: async () => { throw new Error('unused'); } },
    }))({} as never);
    loader2.load({
      url: SEG(2), frag: { start: 4, duration: 2, sn: 2 }, responseType: 'arraybuffer',
    } as never, { timeout: 6000, loadPolicy: { maxLoadTimeMs: 6000 } } as never, {
      onSuccess: () => { throw new Error('should not succeed'); },
      onError: () => { throw new Error('should not error-fallback'); },
      onTimeout: () => { throw new Error('timeout'); },
      onAbort: () => undefined,
    } as never);
    loader2.abort();
    await Promise.resolve();
    await Promise.resolve();
    expect(ordinaryLoads).toBe(0);
    hanging.mockRestore();
    loader2.destroy();
  });
});


it('does not retry a protected 404 through ordinary HTTP or P2P', async () => {
  configurePreparedOriginRangePlaylist(PLAYLIST);
  const originLoad = vi.fn();
  const recoverSegment = vi.fn();
  const fetchSegment = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
  class UnusedOriginLoader {
    load = originLoad;
    destroy() {}
  }
  const Loader = createPeerHlsFragmentLoader({
    mode: 'seed',
    store: new HlsSegmentStore(),
    originLoader: UnusedOriginLoader as never,
    transport: { requestSegment: async () => { throw Error('unused'); }, recoverSegment },
  });
  const loader = new Loader({} as never);
  const code = await new Promise<number>((resolve, reject) => {
    loader.load({ url: SEG(1), frag: { sn: 1, start: 2, duration: 2 } } as never,
      { loadPolicy: { maxLoadTimeMs: 1000 } } as never, {
        onSuccess: () => reject(Error('unexpected success')),
        onError: (error: { code: number }) => resolve(error.code),
        onTimeout: () => reject(Error('unexpected timeout')),
      } as never);
  });
  expect(code).toBe(404);
  expect(fetchSegment).toHaveBeenCalledTimes(1);
  expect(originLoad).not.toHaveBeenCalled();
  expect(recoverSegment).not.toHaveBeenCalled();
  loader.destroy();
});


it('aborts an in-flight socket on source change and releases the shared range lane', async () => {
  configurePreparedOriginRangePlaylist(PLAYLIST);
  let announce!: () => void;
  const began = new Promise<void>(resolve => { announce = resolve; });
  const firstFetch = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    announce();
  }));
  const sourceOne = fetchPreparedOriginByRanges(SEG(0), new AbortController().signal, firstFetch);
  const ended = sourceOne.catch(error => error);
  await began;
  const nextPlaylist = PLAYLIST.replace(`/${PKG}/`, '/replacement/');
  configurePreparedOriginRangePlaylist(nextPlaylist);
  expect((await ended).name).toBe('AbortError');
  expect(firstFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  const nextUrl = new URL('seg_00000.m4s', nextPlaylist).href;
  const secondFetch = vi.fn<typeof fetch>(async () => rangeResponse(Uint8Array.of(3, 4), 0, 2, '"new"'));
  await expect(fetchPreparedOriginByRanges(nextUrl, new AbortController().signal, secondFetch))
    .resolves.toEqual(Uint8Array.of(3, 4).buffer);
  expect(secondFetch).toHaveBeenCalledTimes(1);
});
