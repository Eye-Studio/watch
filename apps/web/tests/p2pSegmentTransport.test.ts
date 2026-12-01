import assert from 'node:assert/strict';
import { test } from 'vitest';
import { decodeSegmentChunk, encodeSegmentChunk, PeerSegmentTransport, rotatePeerCandidates } from '../src/conference/p2pSegmentTransport.ts';

(globalThis as typeof globalThis & { window: typeof globalThis }).window = globalThis;

class FakeChannel extends EventTarget {
  label = 'watch-segments-v1';
  readyState: RTCDataChannelState = 'open';
  binaryType: BinaryType = 'arraybuffer';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  other: FakeChannel | null = null;

  send(data: string | ArrayBuffer) {
    const delivered = data instanceof ArrayBuffer ? data.slice(0) : data;
    queueMicrotask(() => this.other?.onmessage?.(new MessageEvent('message', { data: delivered })));
  }

  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.();
  }
}

const connectedChannels = () => {
  const first = new FakeChannel();
  const second = new FakeChannel();
  first.other = second;
  second.other = first;
  return [first, second] as const;
};

const attach = (transport: PeerSegmentTransport, peerId: string, channel: FakeChannel, remoteType: RTCIceCandidateType | null = 'host') => {
  const pc = {
    sctp: { transport: { iceTransport: { getSelectedCandidatePair: () => remoteType && { local: { type: 'host' }, remote: { type: remoteType } } } } },
    ondatachannel: null as ((event: { channel: RTCDataChannel }) => void) | null,
  };
  transport.attachPeer(peerId, pc as unknown as RTCPeerConnection, false);
  pc.ondatachannel?.({ channel: channel as unknown as RTCDataChannel });
};

test.each(['relay', null] as const)('rejects movie transfers over %s ICE without closing the channel', async (candidateType) => {
  const [sender, receiver] = connectedChannels();
  const requester = new PeerSegmentTransport();
  const provider = new PeerSegmentTransport();
  attach(requester, 'provider', sender, candidateType);
  attach(provider, 'requester', receiver, candidateType);
  assert.deepEqual(requester.availablePeers(), []);
  await assert.rejects(requester.request('provider', 'movie'), /no direct ICE path/);
  assert.equal(sender.readyState, 'open');
});

test('binary frame preserves request id and bytes', () => {
  const requestId = '0123456789abcdef0123456789abcdef';
  const source = Uint8Array.from([0, 1, 127, 255]);
  const decoded = decodeSegmentChunk(encodeSegmentChunk(requestId, source));
  assert.equal(decoded.requestId, requestId);
  assert.deepEqual(decoded.chunk, source);
});

test('peer candidates rotate evenly instead of pinning every request to one seed', () => {
  const peers = ['one', 'two', 'three'];
  assert.deepEqual(rotatePeerCandidates(peers, 0), ['one', 'two', 'three']);
  assert.deepEqual(rotatePeerCandidates(peers, 1), ['two', 'three', 'one']);
  assert.deepEqual(rotatePeerCandidates(peers, 2), ['three', 'one', 'two']);
  assert.deepEqual(rotatePeerCandidates(peers, 3), ['one', 'two', 'three']);
});

test('requests and reassembles a segment over multiple data channel messages', async () => {
  const requester = new PeerSegmentTransport({ chunkSize: 3, requestTimeoutMs: 500 });
  const provider = new PeerSegmentTransport({ chunkSize: 3, requestTimeoutMs: 500 });
  const [requestChannel, providerChannel] = connectedChannels();
  attach(requester, 'provider', requestChannel);
  attach(provider, 'requester', providerChannel);
  const expected = Uint8Array.from([9, 8, 7, 6, 5, 4, 3, 2, 1]);
  provider.setProvider((key) => key === 'segment:42' ? expected.buffer : null);

  const received = await requester.request('provider', 'segment:42');

  assert.deepEqual(new Uint8Array(received), expected);
  assert.deepEqual([...requester.takeReceivedMovieBytes()], [['provider', expected.byteLength]]);
  assert.equal(requester.takeReceivedMovieBytes().size, 0);
  assert.deepEqual([...provider.takeSentMovieBytes()], [['requester', expected.byteLength]]);
  requester.close();
  provider.close();
});

test('only peers that complete the web segment handshake are advertised', async () => {
  const first = new PeerSegmentTransport();
  const second = new PeerSegmentTransport();
  const [firstChannel, secondChannel] = connectedChannels();
  attach(first, 'second', firstChannel);
  assert.deepEqual(first.availablePeers(), []);
  attach(second, 'first', secondChannel);
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.deepEqual(first.availablePeers(), ['second']);
  assert.deepEqual(second.availablePeers(), ['first']);
  first.close();
  second.close();
});

test('rejects missing resources without waiting for timeout', async () => {
  const requester = new PeerSegmentTransport({ requestTimeoutMs: 500 });
  const provider = new PeerSegmentTransport({ requestTimeoutMs: 500 });
  const [requestChannel, providerChannel] = connectedChannels();
  attach(requester, 'provider', requestChannel);
  attach(provider, 'requester', providerChannel);
  provider.setProvider(() => null);

  await assert.rejects(requester.request('provider', 'missing'), /not cached/);
  requester.close();
  provider.close();
});

test('rejects pending requests when a peer disconnects', async () => {
  const requester = new PeerSegmentTransport({ requestTimeoutMs: 5_000 });
  const [requestChannel] = connectedChannels();
  attach(requester, 'provider', requestChannel);
  const pending = requester.request('provider', 'segment');

  requester.detachPeer('provider');

  await assert.rejects(pending, /disconnected/);
  requester.close();
});

const injectControl = (channel: FakeChannel, value: Record<string, unknown>) => {
  channel.send(JSON.stringify({ v: 1, ...value }));
};

const controlledPeer = (reply: (channel: FakeChannel, id: string) => void) => {
  const requester = new PeerSegmentTransport({ requestTimeoutMs: 500 });
  const [local, remote] = connectedChannels();
  remote.onmessage = event => {
    if (typeof event.data !== 'string') return;
    const message = JSON.parse(event.data);
    if (message.type === 'request') reply(remote, message.requestId);
  };
  attach(requester, 'remote', local);
  return { requester, local, remote };
};

for (const byteLength of [-1, 0.5, '4', 32 * 1024 * 1024 + 1]) {
  test(`rejects invalid declared segment length ${JSON.stringify(byteLength)}`, async () => {
    const { requester } = controlledPeer((remote, requestId) => {
      injectControl(remote, { type: 'response', requestId, byteLength });
    });
    try { await assert.rejects(requester.request('remote', 'segment'), /invalid segment size/); }
    finally { requester.close(); }
  });
}

test('rejects a repeated response declaration instead of replacing its expected size', async () => {
  const { requester } = controlledPeer((remote, requestId) => {
    injectControl(remote, { type: 'response', requestId, byteLength: 4 });
    injectControl(remote, { type: 'response', requestId, byteLength: 0 });
    injectControl(remote, { type: 'complete', requestId });
  });
  try { await assert.rejects(requester.request('remote', 'segment'), /invalid segment size/); }
  finally { requester.close(); }
});

test('ignores malformed controls and short binary frames without losing a valid response', async () => {
  const { requester } = controlledPeer((remote, requestId) => {
    remote.send('{');
    remote.send('null');
    remote.send(new ArrayBuffer(3));
    injectControl(remote, { type: 'response', requestId: 'invalid', byteLength: 100 });
    remote.send(JSON.stringify({ v: 99, type: 'response', requestId, byteLength: 100 }));
    injectControl(remote, { type: 'unknown', requestId });
    injectControl(remote, { type: 'response', requestId, byteLength: 2 });
    remote.send(encodeSegmentChunk(requestId, Uint8Array.of(3, 4)));
    injectControl(remote, { type: 'complete', requestId });
  });
  try { assert.deepEqual(new Uint8Array(await requester.request('remote', 'segment')), Uint8Array.of(3, 4)); }
  finally { requester.close(); }
});

test('rejects incomplete and oversized payloads before delivering bytes to the player', async () => {
  for (const payloadSize of [2, 5]) {
    const { requester } = controlledPeer((remote, requestId) => {
      injectControl(remote, { type: 'response', requestId, byteLength: 4 });
      remote.send(encodeSegmentChunk(requestId, new Uint8Array(payloadSize)));
      injectControl(remote, { type: 'complete', requestId });
    });
    try { await assert.rejects(requester.request('remote', 'segment'), /incomplete|too much/); }
    finally { requester.close(); }
  }
});

test('transport cancellation rejects immediately and ignores late peer completion', async () => {
  let capturedId = '';
  const { requester, remote } = controlledPeer((_remote, id) => { capturedId = id; });
  const controller = new AbortController();
  try {
    const pending = requester.request('remote', 'segment', { signal: controller.signal });
    const rejected = assert.rejects(pending, /aborted/);
    await Promise.resolve();
    controller.abort();
    await rejected;
    injectControl(remote, { type: 'response', requestId: capturedId, byteLength: 1 });
    remote.send(encodeSegmentChunk(capturedId, Uint8Array.of(9)));
    injectControl(remote, { type: 'complete', requestId: capturedId });
    await Promise.resolve();
    await assert.rejects(requester.request('remote', 'segment', { signal: controller.signal }), /aborted/);
  } finally { requester.close(); }
});

test('a receiver serves its received bytes onward after the original provider disconnects', async () => {
  const first = new PeerSegmentTransport({ chunkSize: 3 });
  const second = new PeerSegmentTransport({ chunkSize: 3 });
  const third = new PeerSegmentTransport({ chunkSize: 3 });
  const [firstChannel, secondFromFirst] = connectedChannels();
  attach(first, 'second', firstChannel);
  attach(second, 'first', secondFromFirst);
  const bytes = Uint8Array.from({ length: 41 }, (_, i) => i * 3);
  const secondCache = new Map<string, ArrayBuffer>();
  first.setProvider(key => key === 'media|0-0' ? bytes.buffer : null);
  second.setProvider(key => secondCache.get(key) ?? null);
  try {
    secondCache.set('media|0-0', await second.request('first', 'media|0-0'));
    first.close();
    second.detachPeer('first');
    const [secondToThird, thirdChannel] = connectedChannels();
    attach(second, 'third', secondToThird);
    attach(third, 'second', thirdChannel);
    assert.deepEqual(new Uint8Array(await third.request('second', 'media|0-0')), bytes);
  } finally { first.close(); second.close(); third.close(); }
});

test('replacing a channel clears compatibility and rejects the old in-flight request', async () => {
  const { requester, remote } = controlledPeer(() => {});
  try {
    injectControl(remote, { type: 'hello' });
    await Promise.resolve();
    assert.deepEqual(requester.availablePeers(), ['remote']);
    const pending = requester.request('remote', 'segment');
    const rejected = assert.rejects(pending, /replaced/);
    const [replacement] = connectedChannels();
    attach(requester, 'remote', replacement);
    await rejected;
    assert.deepEqual(requester.availablePeers(), []);
  } finally { requester.close(); }
});

test('failed channel sends do not leak the bounded pending-request slots', async () => {
  const { requester, local } = controlledPeer(() => {});
  local.send = () => { throw new Error('SCTP closed during send'); };
  try {
    for (let i = 0; i < 40; i++) {
      await assert.rejects(requester.request('remote', `segment-${i}`), /send failed/);
    }
  } finally { requester.close(); }
});

test('an oversized cached resource is rejected by the provider before binary transfer', async () => {
  const requester = new PeerSegmentTransport();
  const provider = new PeerSegmentTransport();
  const [local, remote] = connectedChannels();
  attach(requester, 'provider', local);
  attach(provider, 'requester', remote);
  provider.setProvider(() => new ArrayBuffer(32 * 1024 * 1024 + 1));
  try { await assert.rejects(requester.request('provider', 'oversized'), /transfer limit/); }
  finally { requester.close(); provider.close(); }
});

test('progressing multi-segment peer transfer survives transient send pressure beyond three seconds', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({ chunkSize: 1024 });
  const receiver = new PeerSegmentTransport();
  const [a, b] = connectedChannels();
  const original = a.send.bind(a);
  let nextSendAt = 0;
  a.send = (frame) => {
    if (frame instanceof ArrayBuffer) {
      if (Date.now() < nextSendAt) throw new DOMException('Temporary queue pressure', 'OperationError');
      nextSendAt = Date.now() + 900;
    }
    original(frame);
  };
  const payload = new Uint8Array(6 * 1024).fill(91);
  seed.setProvider(() => payload.buffer);
  attach(seed, 'receiver', a); attach(receiver, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 0; index < 3; index++) {
      const result = receiver.request('seed', `chunk-${index}`);
      await vi.advanceTimersByTimeAsync(6500);
      assert.deepEqual(new Uint8Array(await result), payload);
    }
  } finally { seed.close(); receiver.close(); vi.useRealTimers(); }
});

test('the cooperative origin request survives the header waiting behind queued media', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport();
  const receiver = new PeerSegmentTransport();
  const [a, b] = connectedChannels();
  const payload = new Uint8Array([3, 6, 9]);
  const served: string[] = [];
  seed.setProvider(key => { served.push(key); return payload.buffer; });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    a.bufferedAmount = 512 * 1024 + 1;
    const result = receiver.requestCooperativeOrigin('seed', 'already-cached', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_200);
    a.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(50);
    assert.deepEqual(new Uint8Array(await result), payload);
    assert.deepEqual(served, ['already-cached']);
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('quiet partial transfer times out and abort clears the next request', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const receiver = new PeerSegmentTransport();
  const [a, b] = connectedChannels();
  attach(receiver, 'seed', b);
  a.send(JSON.stringify({ v: 1, type: 'hello' }));
  a.onmessage = (event) => {
    const request = JSON.parse(event.data);
    if (request.type !== 'request') return;
    a.send(JSON.stringify({ v: 1, type: 'response', requestId: request.requestId, byteLength: 100 }));
    a.send(encodeSegmentChunk(request.requestId, new Uint8Array([1])));
  };
  try {
    await vi.advanceTimersByTimeAsync(0);
    const stalled = assert.rejects(receiver.request('seed', 'stalled'), /timed out/);
    await vi.advanceTimersByTimeAsync(2600); await stalled;
    const controller = new AbortController();
    const aborted = assert.rejects(receiver.request('seed', 'cancelled', { signal: controller.signal }), /aborted/);
    controller.abort(); await aborted;
  } finally { receiver.close(); vi.useRealTimers(); }
});

test('buffer drain remains progress even while above the high water mark', async () => {
  const { vi } = await import('vitest'); vi.useFakeTimers();
  const seed = new PeerSegmentTransport(); const receiver = new PeerSegmentTransport();
  const [a, b] = connectedChannels(); seed.setProvider(() => new Uint8Array([7]).buffer);
  attach(seed, 'receiver', a); attach(receiver, 'seed', b);
  await vi.advanceTimersByTimeAsync(0);
  a.bufferedAmount = 900_000;
  const drain = setInterval(() => { a.bufferedAmount = Math.max(0, a.bufferedAmount - 100_000); }, 1000);
  const result = receiver.request('seed', 'draining', { timeoutMs: 6000 });
  try { await vi.advanceTimersByTimeAsync(5000); assert.deepEqual(new Uint8Array(await result), new Uint8Array([7])); }
  finally { clearInterval(drain); seed.close(); receiver.close(); vi.useRealTimers(); }
});

test('duplicate or oversized response headers cannot renew or reserve a transfer', async () => {
  const receiver = new PeerSegmentTransport(); const [a, b] = connectedChannels(); attach(receiver, 'seed', b);
  a.send(JSON.stringify({ v: 1, type: 'hello' })); await Promise.resolve();
  let duplicate = true;
  a.onmessage = (event) => {
    const request = JSON.parse(event.data); if (request.type !== 'request') return;
    const header = { v: 1, type: 'response', requestId: request.requestId, byteLength: duplicate ? 2 : 33 * 1024 * 1024 };
    a.send(JSON.stringify(header)); if (duplicate) a.send(JSON.stringify(header));
  };
  try { await assert.rejects(receiver.request('seed', 'duplicate'), /invalid segment size/); duplicate = false; await assert.rejects(receiver.request('seed', 'oversize'), /invalid segment size/); }
  finally { receiver.close(); }
});

test('provider and error-control failure leave no stuck serving slot', async () => {
  const seed = new PeerSegmentTransport(); const receiver = new PeerSegmentTransport({ requestTimeoutMs: 20 });
  const [a, b] = connectedChannels(); attach(seed, 'receiver', a); attach(receiver, 'seed', b); await Promise.resolve();
  const send = a.send.bind(a);
  a.send = (frame) => { if (typeof frame === 'string' && JSON.parse(frame).type === 'error') throw new DOMException('Closed during send', 'InvalidStateError'); send(frame); };
  seed.setProvider(() => null);
  for (let i = 0; i < 5; i++) await assert.rejects(receiver.request('seed', 'missing'), /timed out/);
  a.send = send; seed.setProvider(() => new Uint8Array([9]).buffer);
  try { assert.deepEqual(new Uint8Array(await receiver.request('seed', 'cached')), new Uint8Array([9])); }
  finally { seed.close(); receiver.close(); }
});

test('concurrent response reservations cannot exceed the aggregate memory cap', async () => {
  const receiver = new PeerSegmentTransport(); const [a, b] = connectedChannels(); attach(receiver, 'seed', b);
  a.send(JSON.stringify({ v: 1, type: 'hello' })); await Promise.resolve();
  a.onmessage = (event) => { const request = JSON.parse(event.data); if (request.type === 'request') a.send(JSON.stringify({ v: 1, type: 'response', requestId: request.requestId, byteLength: request.key === 'third' ? 1 : 32 * 1024 * 1024 })); };
  const first = assert.rejects(receiver.request('seed', 'first'), /disconnected/);
  const second = assert.rejects(receiver.request('seed', 'second'), /disconnected/);
  try { await assert.rejects(receiver.request('seed', 'third'), /invalid segment size/); }
  finally { receiver.close(); await first; await second; }
});

test('active payload idle budget is independent of the short discovery remainder', async () => {
  const { vi } = await import('vitest'); vi.useFakeTimers();
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 2500 }); const [a, b] = connectedChannels();
  attach(receiver, 'seed', b); a.send(JSON.stringify({ v: 1, type: 'hello' })); await vi.advanceTimersByTimeAsync(0);
  a.onmessage = (event) => {
    const request = JSON.parse(event.data); if (request.type !== 'request') return;
    a.send(JSON.stringify({ v: 1, type: 'response', requestId: request.requestId, byteLength: 2 }));
    a.send(encodeSegmentChunk(request.requestId, new Uint8Array([1])));
    setTimeout(() => {
      a.send(encodeSegmentChunk(request.requestId, new Uint8Array([2])));
      a.send(JSON.stringify({ v: 1, type: 'complete', requestId: request.requestId }));
    }, 500);
  };
  try { const result = receiver.request('seed', 'short-discovery', { timeoutMs: 50 }); await vi.advanceTimersByTimeAsync(600); assert.deepEqual(new Uint8Array(await result), new Uint8Array([1, 2])); }
  finally { receiver.close(); vi.useRealTimers(); }
});

test('empty binary frames do not keep an idle transfer alive', async () => {
  const { vi } = await import('vitest'); vi.useFakeTimers();
  const receiver = new PeerSegmentTransport(); const [a, b] = connectedChannels(); attach(receiver, 'seed', b);
  a.send(JSON.stringify({ v: 1, type: 'hello' })); await vi.advanceTimersByTimeAsync(0);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  a.onmessage = (event) => {
    const request = JSON.parse(event.data); if (request.type !== 'request') return;
    a.send(JSON.stringify({ v: 1, type: 'response', requestId: request.requestId, byteLength: 2 }));
    a.send(encodeSegmentChunk(request.requestId, new Uint8Array([1])));
    heartbeat = setInterval(() => a.send(encodeSegmentChunk(request.requestId, new Uint8Array())), 500);
  };
  try { const result = assert.rejects(receiver.request('seed', 'empty-heartbeats'), /timed out/); await vi.advanceTimersByTimeAsync(2600); await result; }
  finally { clearInterval(heartbeat); receiver.close(); vi.useRealTimers(); }
});

test('a responsive cache wins while an earlier cache is still waiting', async () => {
  const receiver = new PeerSegmentTransport();
  const slow = new PeerSegmentTransport();
  const fast = new PeerSegmentTransport();
  const [receiverSlow, slowChannel] = connectedChannels();
  const [receiverFast, fastChannel] = connectedChannels();
  attach(receiver, 'slow', receiverSlow);
  attach(slow, 'receiver', slowChannel);
  attach(receiver, 'fast', receiverFast);
  attach(fast, 'receiver', fastChannel);

  let slowStarted = false;
  let slowCancelled = false;
  slow.setProvider((_, { signal }) => new Promise(resolve => {
    slowStarted = true;
    signal.addEventListener('abort', () => {
      slowCancelled = true;
      resolve(null);
    }, { once: true });
  }));
  fast.setProvider(() => Uint8Array.of(1, 2, 3).buffer);
  try {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    assert.deepEqual(receiver.availablePeers(), ['slow', 'fast']);
    const bytes = await receiver.requestFromPeers('cache-key', {
      signal: new AbortController().signal,
      cacheOnly: true,
      discoveryDeadline: performance.now() + 500,
    });
    assert.deepEqual(new Uint8Array(bytes), Uint8Array.of(1, 2, 3));
    assert.equal(slowStarted, true);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    assert.equal(slowCancelled, true);
  } finally {
    receiver.close();
    slow.close();
    fast.close();
  }
});

test('the segment provider receives the attached room peer identity for every acquisition', async () => {
  const seed = new PeerSegmentTransport();
  const authenticated = new PeerSegmentTransport();
  const guest = new PeerSegmentTransport();
  const [a, b] = connectedChannels();
  const [c, d] = connectedChannels();
  const seen: string[] = [];
  seed.setProvider((key, _options, attachedPeer) => {
    assert.equal(key, 'prepared-playlist');
    seen.push(attachedPeer);
    return attachedPeer === 'authenticated-socket' ? Uint8Array.of(17).buffer : null;
  });
  attach(seed, 'authenticated-socket', a);
  attach(authenticated, 'seed', b);
  attach(seed, 'anonymous-socket', c);
  attach(guest, 'seed', d);
  try {
    await assert.rejects(guest.request('seed', 'prepared-playlist'), /not cached/);
    assert.deepEqual(new Uint8Array(await authenticated.request('seed', 'prepared-playlist')), Uint8Array.of(17));
    assert.deepEqual(seen, ['anonymous-socket', 'authenticated-socket']);
  } finally {
    seed.close(); authenticated.close(); guest.close();
  }
});
