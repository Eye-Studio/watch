import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { PeerSegmentTransport } from '../src/conference/p2pSegmentTransport';
import { HlsSegmentStore, createHlsSegmentKey } from '../src/media/p2pHls';
import { MP4_BLOCK_SIZE, P2pMp4Source, mp4BlockKey, mp4MetadataKey } from '../src/media/p2pMp4';
(globalThis as typeof globalThis & { window: typeof globalThis }).window = globalThis;
class Channel {
  label = 'watch-segments-v1'; readyState = 'open'; binaryType = 'arraybuffer'; bufferedAmount = 0; bufferedAmountLowThreshold = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror = null; other!: Channel;
  send(data: string | ArrayBuffer) { const copy = typeof data === 'string' ? data : data.slice(0); queueMicrotask(() => this.other.onmessage?.({ data: copy })); }
  close() { this.readyState = 'closed'; this.onclose?.(); }
}
function pair() {
  const requester = new PeerSegmentTransport(), provider = new PeerSegmentTransport();
  const a = new Channel(), b = new Channel(); a.other = b; b.other = a;
  const attach = (transport: PeerSegmentTransport, id: string, channel: Channel) => {
    const pc = directPeerConnection(); transport.attachPeer(id, pc as any, false); pc.ondatachannel({ channel });
  };
  attach(requester, 'provider', a); attach(provider, 'receiver', b);
  return { requester, provider, a, b, close: () => { requester.close(); provider.close(); } };
}
const descriptor = (index: number) => {
  const url = `https://origin.test/segment-${index}.ts?secret=local`;
  return { key: createHlsSegmentKey({ url }), url, mediaStartSeconds: index * 6, mediaDurationSeconds: 6 };
};
const opts = (signal = new AbortController().signal) => ({ signal, allowOrigin: true, onPending() {} });

const directPeerConnection = () => ({
  ondatachannel: null as any,
  sctp: { transport: { iceTransport: { getSelectedCandidatePair: () => ({
    local: { type: 'host' }, remote: { type: 'host' },
  }) } } },
});

test('uncached consecutive chunks are fetched only by provider then sent unchanged over channel', async () => {
  const mesh = pair(), store = new HlsSegmentStore(); let calls = 0;
  const source = [1, 2, 3].map(index => Uint8Array.from({ length: 150_000 + index }, (_, n) => (n + index) % 251));
  const origin = vi.fn<typeof fetch>(async input => { calls++; return new Response(source[Number(/segment-(\d+)/.exec(String(input))![1]) - 1]); });
  mesh.provider.setProvider((key, options) => store.provide(key, options, origin));
  try {
    await Promise.resolve();
    for (let index = 1; index <= 3; index++) {
      const item = descriptor(index); store.register(item);
      await assert.rejects(mesh.requester.request('provider', item.key), /not cached/);
      assert.equal(calls, index - 1, 'cache-only request cannot start HTTP');
      const data = await mesh.requester.request('provider', item.key, { allowOrigin: true });
      const hash = (value: ArrayBuffer | Uint8Array) => createHash('sha256').update(new Uint8Array(value as ArrayBuffer)).digest('hex');
      assert.equal(hash(data), hash(source[index - 1]));
      assert.equal(calls, index);
    }
  } finally { mesh.close(); }
});

test('duplicate demands share one HTTP fetch; cancelling one waiter retains the other', async () => {
  const store = new HlsSegmentStore(), item = descriptor(2); store.register(item);
  let resolve!: (value: Response) => void, signal: AbortSignal | undefined;
  const origin = vi.fn<typeof fetch>((_url, init) => { signal = init?.signal ?? undefined; return new Promise(r => { resolve = r; }); });
  const a = new AbortController(), b = new AbortController();
  const first = store.provide(item.key, opts(a.signal), origin) as Promise<ArrayBuffer>;
  const second = store.provide(item.key, opts(b.signal), origin) as Promise<ArrayBuffer>;
  const failed = assert.rejects(first, { name: 'AbortError' }); a.abort(); await failed;
  assert.equal(signal?.aborted, false); assert.equal(origin.mock.calls.length, 1);
  resolve(new Response(Uint8Array.of(4, 5))); assert.deepEqual(new Uint8Array(await second), Uint8Array.of(4, 5));
});

test('unknown keys, mutated ranges and cache-only requests never invoke origin', async () => {
  const store = new HlsSegmentStore(), item = descriptor(3); store.register(item);
  const origin = vi.fn<typeof fetch>();
  assert.equal(store.provide('https://evil.test/secret|0-0', opts(), origin), null);
  assert.equal(store.provide(item.key.replace('|0-0', '|0-1024'), opts(), origin), null);
  assert.equal(store.provide(item.key, { ...opts(), allowOrigin: false }, origin), null);
  assert.equal(origin.mock.calls.length, 0);
});

test('source clear aborts pending HTTP and cannot repopulate source cache', async () => {
  const store = new HlsSegmentStore(), item = descriptor(4); store.register(item);
  let resolve!: (value: Response) => void, signal: AbortSignal | undefined;
  const origin = vi.fn<typeof fetch>((_url, init) => { signal = init?.signal ?? undefined; return new Promise(r => { resolve = r; }); });
  const result = store.provide(item.key, opts(), origin) as Promise<ArrayBuffer>;
  const rejected = assert.rejects(result); store.clear(); assert.equal(signal?.aborted, true);
  resolve(new Response(Uint8Array.of(1))); await rejected; assert.equal(store.size, 0);
});

test('pending acknowledgment lets selected origin fill exceed discovery idle, while unsolicited cache-only pending does not', async () => {
  vi.useFakeTimers();
  const mesh = pair(), store = new HlsSegmentStore(), item = descriptor(5); store.register(item);
  const origin = vi.fn<typeof fetch>(async () => { await new Promise(r => setTimeout(r, 4000)); return new Response(Uint8Array.of(7)); });
  mesh.provider.setProvider((key, options) => store.provide(key, options, origin));
  try {
    await Promise.resolve();
    const result = mesh.requester.request('provider', item.key, { timeoutMs: 100, allowOrigin: true });
    await vi.advanceTimersByTimeAsync(3999); assert.equal(origin.mock.calls.length, 1);
    await vi.advanceTimersByTimeAsync(1); assert.deepEqual(new Uint8Array(await result), Uint8Array.of(7));
  } finally { mesh.close(); vi.useRealTimers(); }
});

test('last demand cancellation sends cancel and aborts provider HTTP', async () => {
  const mesh = pair(), store = new HlsSegmentStore(), item = descriptor(6); store.register(item);
  let signal: AbortSignal | undefined;
  const origin = vi.fn<typeof fetch>((_url, init) => { signal = init?.signal ?? undefined; return new Promise((_r, reject) => signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true })); });
  mesh.provider.setProvider((key, options) => store.provide(key, options, origin));
  try {
    await Promise.resolve(); const controller = new AbortController();
    const result = mesh.requester.request('provider', item.key, { allowOrigin: true, signal: controller.signal });
    const rejected = assert.rejects(result); await new Promise(r => setTimeout(r, 5));
    controller.abort(); await rejected; await new Promise(r => setTimeout(r, 5)); assert.equal(signal?.aborted, true);
  } finally { mesh.close(); }
});

test('MP4 demand uses current version and exact canonical block; no peer recursion or arbitrary URL', async () => {
  const url = 'https://origin.test/movie.mp4?token=mine', length = MP4_BLOCK_SIZE * 3;
  const origin = vi.fn<typeof fetch>(async (_url, init) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range')!)!;
    const start = Number(a), end = Number(b);
    return new Response(Uint8Array.from({ length: end - start + 1 }, (_, n) => (n + start) % 251), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${length}`, ETag: '"same"' } });
  });
  const peer = vi.fn(async () => { throw new Error('no cache'); });
  const source = new P2pMp4Source({ url, peerTransport: { requestSegment: peer }, fetch: origin });
  const meta = await source.metadata(); assert.equal(peer.mock.calls.length, 1);
  source.sealForProvider();
  for (const start of [0, MP4_BLOCK_SIZE, 2 * MP4_BLOCK_SIZE]) {
    const key = mp4BlockKey(url, meta.version, start, start + MP4_BLOCK_SIZE);
    const data = await source.provideDemand(key, opts()); assert.ok(data); assert.equal(data.byteLength, MP4_BLOCK_SIZE);
    assert.equal(new Uint8Array(data)[5], (start + 5) % 251);
  }
  const before = origin.mock.calls.length;
  assert.equal(source.provideDemand(mp4BlockKey(url, 'wrong', 0, MP4_BLOCK_SIZE), opts()), null);
  assert.equal(source.provideDemand(mp4BlockKey('https://evil.test/movie', meta.version, 0, MP4_BLOCK_SIZE), opts()), null);
  assert.equal(origin.mock.calls.length, before); assert.equal(peer.mock.calls.length, 1);
  assert.ok(source.provide(mp4MetadataKey(url))); source.dispose();
});

test('cache-only sweep finds a later cached peer before asking any origin to fill', async () => {
  const receiver = new PeerSegmentTransport(), providers: PeerSegmentTransport[] = [];
  const demandCalls: string[] = [];
  const connect = (id: string, cached: boolean) => {
    const provider = new PeerSegmentTransport(); providers.push(provider);
    const a = new Channel(), b = new Channel(); a.other = b; b.other = a;
    for (const [transport, peer, channel] of [[receiver, id, a], [provider, 'receiver', b]] as const) {
      const pc = directPeerConnection(); transport.attachPeer(peer, pc as any, false); pc.ondatachannel({ channel });
    }
    provider.setProvider((_key, options) => { if (options.allowOrigin) demandCalls.push(id); return cached ? Uint8Array.of(8).buffer : null; });
  };
  connect('uncached', false); connect('cached', true); connect('unused', false);
  try { await Promise.resolve(); assert.deepEqual(new Uint8Array(await receiver.requestFromPeers('key', { signal: opts().signal })), Uint8Array.of(8)); assert.deepEqual(demandCalls, []); }
  finally { receiver.close(); providers.forEach(p => p.close()); }
});

test('explicit failure at selected origin provider advances serially to healthy provider', async () => {
  const receiver = new PeerSegmentTransport(), providers: PeerSegmentTransport[] = [];
  const originCalls: string[] = []; let active = 0, peak = 0;
  for (const id of ['blocked', 'miss', 'healthy']) {
    const provider = new PeerSegmentTransport(); providers.push(provider);
    const a = new Channel(), b = new Channel(); a.other = b; b.other = a;
    for (const [transport, peer, channel] of [[receiver, id, a], [provider, 'receiver', b]] as const) {
      const pc = directPeerConnection(); transport.attachPeer(peer, pc as any, false); pc.ondatachannel({ channel });
    }
    provider.setProvider(async (_key, options) => {
      if (!options.allowOrigin || id === 'miss') return null;
      options.onPending(); originCalls.push(id); peak = Math.max(peak, ++active);
      try { await new Promise(r => setTimeout(r, 1)); if (id === 'blocked') throw new Error('origin blocked'); return Uint8Array.of(9).buffer; }
      finally { active--; }
    });
  }
  try { await Promise.resolve(); assert.deepEqual(new Uint8Array(await receiver.requestFromPeers('key', { signal: opts().signal })), Uint8Array.of(9)); assert.deepEqual(originCalls, ['blocked', 'healthy']); assert.equal(peak, 1); }
  finally { receiver.close(); providers.forEach(p => p.close()); }
});

test('unsolicited pending cannot extend a cache-only request timeout', async () => {
  vi.useFakeTimers(); const mesh = pair();
  try {
    await Promise.resolve();
    mesh.b.onmessage = event => {
      if (typeof event.data !== 'string') return; const message = JSON.parse(event.data);
      if (message.type === 'request') mesh.b.send(JSON.stringify({ v: 1, type: 'pending', requestId: message.requestId }));
    };
    const request = mesh.requester.request('provider', 'key', { timeoutMs: 100 });
    const rejected = assert.rejects(request, /timed out/); await vi.advanceTimersByTimeAsync(100); await rejected;
  } finally { mesh.close(); vi.useRealTimers(); }
});

test('MP4 local fallback and duplicate remote demand coalesce the same origin block', async () => {
  const url = 'https://origin.test/parallel.mp4', length = MP4_BLOCK_SIZE * 2;
  let resolveBody!: (value: Response) => void;
  const origin = vi.fn<typeof fetch>(async (_url, init) => {
    const range = new Headers(init?.headers).get('Range');
    if (range === 'bytes=0-0') return new Response(Uint8Array.of(0), { status: 206, headers: { 'Content-Range': `bytes 0-0/${length}`, ETag: '"same"' } });
    return new Promise(resolve => { resolveBody = resolve; });
  });
  const source = new P2pMp4Source({ url, fetch: origin, peerTransport: { requestSegment: async () => { throw new Error('no peer cache'); } } });
  const meta = await source.metadata();
  const local = source.read(0, 10); await new Promise(r => setTimeout(r, 0));
  const key = mp4BlockKey(url, meta.version, 0, MP4_BLOCK_SIZE);
  const remote = source.provideDemand(key, opts()) as Promise<ArrayBuffer>;
  assert.equal(origin.mock.calls.length, 2, 'one metadata request and one shared block request');
  resolveBody(new Response(new Uint8Array(MP4_BLOCK_SIZE), { status: 206, headers: { 'Content-Range': `bytes 0-${MP4_BLOCK_SIZE - 1}/${length}`, ETag: '"same"' } }));
  assert.equal((await local).byteLength, 10); assert.equal((await remote).byteLength, MP4_BLOCK_SIZE); source.dispose();
});

test('MP4 dispose aborts a shared local/remote origin block and late body cannot repopulate bytes', async () => {
  const url = 'https://origin.test/stale.mp4', length = MP4_BLOCK_SIZE;
  let resolveBody!: (value: Response) => void, originSignal: AbortSignal | undefined;
  const origin = vi.fn<typeof fetch>(async (_url, init) => {
    if (new Headers(init?.headers).get('Range') === 'bytes=0-0') return new Response(Uint8Array.of(0), { status: 206, headers: { 'Content-Range': `bytes 0-0/${length}`, ETag: '"same"' } });
    originSignal = init?.signal ?? undefined; return new Promise(resolve => { resolveBody = resolve; });
  });
  const source = new P2pMp4Source({ url, fetch: origin, peerTransport: { requestSegment: async () => { throw new Error('no peer cache'); } } });
  const meta = await source.metadata(), key = mp4BlockKey(url, meta.version, 0, length);
  const local = source.read(0, 10); const localRejected = assert.rejects(local);
  await new Promise(r => setTimeout(r, 0));
  const remote = source.provideDemand(key, opts()) as Promise<ArrayBuffer>; const remoteRejected = assert.rejects(remote);
  source.dispose(); assert.equal(originSignal?.aborted, true);
  resolveBody(new Response(new Uint8Array(length), { status: 206, headers: { 'Content-Range': `bytes 0-${length - 1}/${length}`, ETag: '"same"' } }));
  await Promise.all([localRejected, remoteRejected]); assert.equal(source.provide(key), null);
});

test('same URL room adoption retains only verified recipes, cancels old jobs and clears payloads', async () => {
  const store = new HlsSegmentStore(), item = descriptor(7); store.register(item);
  let firstSignal: AbortSignal | undefined, resolveOld!: (value: Response) => void;
  const origin = vi.fn<typeof fetch>((_url, init) => {
    if (origin.mock.calls.length === 1) { firstSignal = init?.signal ?? undefined; return new Promise(resolve => { resolveOld = resolve; }); }
    return Promise.resolve(new Response(Uint8Array.of(8)));
  });
  const old = store.provide(item.key, opts(), origin) as Promise<ArrayBuffer>; const rejected = assert.rejects(old);
  store.clear({ keepRecipes: true }); assert.equal(firstSignal?.aborted, true); assert.equal(store.get(item.key), null);
  const current = store.provide(item.key, opts(), origin) as Promise<ArrayBuffer>;
  resolveOld(new Response(Uint8Array.of(1))); await rejected;
  assert.deepEqual(new Uint8Array(await current), Uint8Array.of(8));
  store.clear(); assert.equal(store.provide(item.key, opts(), origin), null);
});
