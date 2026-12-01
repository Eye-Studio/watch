import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  decodeSegmentChunk,
  encodeOwnerWaitBudgetMs,
  encodeSegmentChunk,
  parseOwnerFillQueueDepth,
  parseOwnerWaitBudgetMs,
  PeerSegmentTransport,
  rotatePeerCandidates,
} from '../src/conference/p2pSegmentTransport.ts';

(globalThis as typeof globalThis & { window: typeof globalThis }).window = globalThis;


test('parseOwnerFillQueueDepth accepts only integers 0..32', () => {
  assert.equal(parseOwnerFillQueueDepth(0), 0);
  assert.equal(parseOwnerFillQueueDepth(2), 2);
  assert.equal(parseOwnerFillQueueDepth(32), 32);
  assert.equal(parseOwnerFillQueueDepth(33), undefined);
  assert.equal(parseOwnerFillQueueDepth(-1), undefined);
  assert.equal(parseOwnerFillQueueDepth(1.5), undefined);
  assert.equal(parseOwnerFillQueueDepth('1'), undefined);
  assert.equal(parseOwnerFillQueueDepth(undefined), undefined);
});

test('parseOwnerWaitBudgetMs accepts only integers 1..6000', () => {
  assert.equal(parseOwnerWaitBudgetMs(1), 1);
  assert.equal(parseOwnerWaitBudgetMs(6_000), 6_000);
  assert.equal(parseOwnerWaitBudgetMs(0), undefined);
  assert.equal(parseOwnerWaitBudgetMs(6_001), undefined);
  assert.equal(parseOwnerWaitBudgetMs(1.5), undefined);
  assert.equal(parseOwnerWaitBudgetMs('100'), undefined);
  assert.equal(encodeOwnerWaitBudgetMs(6_000), 6_000);
  assert.equal(encodeOwnerWaitBudgetMs(6_500), 6_000);
  assert.equal(encodeOwnerWaitBudgetMs(0.4), undefined);
});

type FakeSendRecord = {
  kind: 'control' | 'binary';
  size: number;
  type?: string;
  requestId?: string;
};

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
  /** When set, send() accumulates bufferedAmount like a real RTCDataChannel. */
  accumulateBufferedAmount = false;
  readonly sendLog: FakeSendRecord[] = [];

  send(data: string | ArrayBuffer) {
    const size = typeof data === 'string'
      ? new TextEncoder().encode(data).byteLength
      : data.byteLength;
    if (this.accumulateBufferedAmount) this.bufferedAmount += size;
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { type?: string; requestId?: string };
        this.sendLog.push({ kind: 'control', size, type: parsed.type, requestId: parsed.requestId });
      } catch {
        this.sendLog.push({ kind: 'control', size });
      }
    } else {
      const framed = new Uint8Array(data);
      const requestId = framed.byteLength >= 32 ? new TextDecoder().decode(framed.subarray(0, 32)) : undefined;
      this.sendLog.push({ kind: 'binary', size, requestId });
    }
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

test('segmentChannelRecoveryView exposes readyState and direct ICE without addresses', () => {
  const transport = new PeerSegmentTransport();
  const connecting = new FakeChannel();
  connecting.readyState = 'connecting';
  const relayChannel = new FakeChannel();
  relayChannel.readyState = 'connecting';
  assert.deepEqual(transport.segmentChannelRecoveryView('missing'), {
    readyState: null,
    helloCompatible: false,
    hadOpened: false,
    localIceType: null,
    remoteIceType: null,
    directIce: false,
  });
  attach(transport, 'peer', connecting, 'prflx');
  assert.deepEqual(transport.segmentChannelRecoveryView('peer'), {
    readyState: 'connecting',
    helloCompatible: false,
    hadOpened: false,
    localIceType: 'host',
    remoteIceType: 'prflx',
    directIce: true,
  });
  attach(transport, 'relay-peer', relayChannel, 'relay');
  assert.equal(transport.segmentChannelRecoveryView('relay-peer').directIce, false);
  transport.close();
});

test('unexpected open→closed keeps hadOpened and notifies once; intentional detach clears it', () => {
  const transport = new PeerSegmentTransport();
  const channel = new FakeChannel();
  channel.readyState = 'connecting';
  const closedPeers: string[] = [];
  const stop = transport.observeUnexpectedChannelClose((peerId) => closedPeers.push(peerId));
  attach(transport, 'peer', channel, 'host');
  assert.equal(transport.segmentChannelRecoveryView('peer').hadOpened, false);
  channel.readyState = 'open';
  channel.onopen?.();
  assert.equal(transport.segmentChannelRecoveryView('peer').hadOpened, true);
  channel.close();
  assert.deepEqual(closedPeers, ['peer']);
  assert.deepEqual(transport.segmentChannelRecoveryView('peer'), {
    readyState: null,
    helloCompatible: false,
    hadOpened: true,
    localIceType: null,
    remoteIceType: null,
    directIce: false,
  });
  // Intentional cleanup must not rebuild and must clear the open epoch.
  const leftover = new FakeChannel();
  leftover.readyState = 'open';
  attach(transport, 'peer-b', leftover, 'host');
  assert.equal(transport.segmentChannelRecoveryView('peer-b').hadOpened, true);
  transport.detachPeer('peer-b');
  assert.equal(transport.segmentChannelRecoveryView('peer-b').hadOpened, false);
  assert.deepEqual(closedPeers, ['peer']);
  stop();
  transport.close();
});

test('stale hello on a closed mapped channel is not reported healthy', async () => {
  const transport = new PeerSegmentTransport();
  const [local, remote] = connectedChannels();
  const remoteTransport = new PeerSegmentTransport();
  attach(transport, 'peer', local, 'host');
  attach(remoteTransport, 'local', remote, 'host');
  await Promise.resolve();
  assert.equal(transport.segmentChannelRecoveryView('peer').helloCompatible, true);
  assert.equal(transport.segmentChannelRecoveryView('peer').readyState, 'open');
  // Simulate missing onclose: channel dies in place with leftover compatiblePeers.
  local.readyState = 'closed';
  assert.equal(transport.segmentChannelRecoveryView('peer').readyState, 'closed');
  assert.equal(transport.segmentChannelRecoveryView('peer').helloCompatible, false);
  transport.close();
  remoteTransport.close();
});

test('onerror follows the same unexpected-close path once; late onclose does not duplicate', () => {
  const transport = new PeerSegmentTransport();
  const channel = new FakeChannel();
  channel.readyState = 'connecting';
  const closedPeers: string[] = [];
  const stop = transport.observeUnexpectedChannelClose((peerId) => closedPeers.push(peerId));
  attach(transport, 'peer', channel, 'host');
  channel.readyState = 'open';
  channel.onopen?.();
  channel.onerror?.();
  assert.deepEqual(closedPeers, ['peer']);
  // Browser may still deliver onclose after error; must not notify again.
  channel.onclose?.();
  assert.deepEqual(closedPeers, ['peer']);
  stop();
  transport.close();
});

test('reopenOwnerChannel creates a fresh movie DC on the same connected PC', () => {
  const transport = new PeerSegmentTransport();
  const created: FakeChannel[] = [];
  const pc = {
    sctp: { transport: { iceTransport: { getSelectedCandidatePair: () => ({ local: { type: 'host' }, remote: { type: 'host' } }) } } },
    ondatachannel: null as ((event: { channel: RTCDataChannel }) => void) | null,
    createDataChannel: (label: string) => {
      assert.equal(label, 'watch-segments-v1');
      const channel = new FakeChannel();
      channel.readyState = 'connecting';
      created.push(channel);
      return channel as unknown as RTCDataChannel;
    },
  };
  const first = new FakeChannel();
  first.readyState = 'connecting';
  transport.attachPeer('peer', pc as unknown as RTCPeerConnection, false);
  pc.ondatachannel?.({ channel: first as unknown as RTCDataChannel });
  first.readyState = 'open';
  first.onopen?.();
  first.close();
  assert.equal(transport.segmentChannelRecoveryView('peer').hadOpened, true);
  assert.equal(transport.segmentChannelRecoveryView('peer').readyState, null);
  assert.equal(transport.reopenOwnerChannel('peer', pc as unknown as RTCPeerConnection), true);
  assert.equal(created.length, 1);
  assert.equal(transport.segmentChannelRecoveryView('peer').readyState, 'connecting');
  // Prior open epoch survives unexpected close so closed-recovery traces stay correlated.
  assert.equal(transport.segmentChannelRecoveryView('peer').hadOpened, true);
  // Open channel must not be replaced.
  created[0]!.readyState = 'open';
  created[0]!.onopen?.();
  assert.equal(transport.reopenOwnerChannel('peer', pc as unknown as RTCPeerConnection), false);
  assert.equal(created.length, 1);
  transport.close();
});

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

test('prepared owner mid-body: discovery stall (old) cancels; active-transfer (new) survives', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const readyEpoch = 'e'.repeat(64);

  // Old path: no preparedOwnerEpoch → post-response stall stays discovery 2.5s.
  {
    const [a, b] = connectedChannels();
    const viewer = new PeerSegmentTransport({ requestTimeoutMs: 2_500 });
    const cancels: string[] = [];
    const originalSend = b.send.bind(b);
    b.send = (data: string | ArrayBuffer) => {
      if (typeof data === 'string') {
        try {
          const parsed = JSON.parse(data) as { type?: string };
          if (parsed.type === 'cancel') cancels.push('cancel');
        } catch { /* ignore */ }
      }
      return originalSend(data);
    };
    attach(viewer, 'seed', b);
    // Wire fixture after attach so it owns request handling (no real provider).
    a.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const request = JSON.parse(event.data) as { type?: string; requestId?: string };
      if (request.type !== 'request' || typeof request.requestId !== 'string') return;
      const requestId = request.requestId;
      a.send(JSON.stringify({ v: 1, type: 'response', requestId, byteLength: 2 }));
      a.send(encodeSegmentChunk(requestId, new Uint8Array([1])));
      setTimeout(() => {
        a.send(encodeSegmentChunk(requestId, new Uint8Array([2])));
        a.send(JSON.stringify({ v: 1, type: 'complete', requestId }));
      }, 5_000);
    };
    try {
      a.send(JSON.stringify({ v: 1, type: 'hello', demandFill: true }));
      await vi.advanceTimersByTimeAsync(0);
      const timedOut = assert.rejects(
        viewer.request('seed', 'old-discovery-gap', { allowOrigin: true, timeoutMs: 2_500 }),
        /timed out/,
      );
      await vi.advanceTimersByTimeAsync(2_600);
      await timedOut;
      assert.ok(cancels.includes('cancel'));
    } finally {
      viewer.close();
    }
  }

  // New path: preparedOwnerEpoch → post-response stall uses ≤30s active-transfer bound.
  {
    const [a, b] = connectedChannels();
    const viewer = new PeerSegmentTransport();
    viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
    const cancels: string[] = [];
    const originalSend = b.send.bind(b);
    b.send = (data: string | ArrayBuffer) => {
      if (typeof data === 'string') {
        try {
          const parsed = JSON.parse(data) as { type?: string };
          if (parsed.type === 'cancel') cancels.push('cancel');
        } catch { /* ignore */ }
      }
      return originalSend(data);
    };
    attach(viewer, 'owner', b);
    a.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const request = JSON.parse(event.data) as { type?: string; requestId?: string };
      if (request.type !== 'request' || typeof request.requestId !== 'string') return;
      const requestId = request.requestId;
      a.send(JSON.stringify({ v: 1, type: 'pending', requestId, ownerFillQueueDepth: 1 }));
      a.send(JSON.stringify({ v: 1, type: 'response', requestId, byteLength: 2 }));
      a.send(encodeSegmentChunk(requestId, new Uint8Array([9])));
      setTimeout(() => {
        a.send(encodeSegmentChunk(requestId, new Uint8Array([8])));
        a.send(JSON.stringify({ v: 1, type: 'complete', requestId }));
      }, 5_000);
    };
    try {
      a.send(JSON.stringify({
        v: 1,
        type: 'hello',
        demandFill: true,
        cooperativeLoad: true,
        preparedSplit: true,
        preparedReadyEpoch: readyEpoch,
      }));
      await vi.advanceTimersByTimeAsync(0);
      const result = viewer.requestCooperativeOrigin(
        'owner',
        'seg_body_gap.m4s',
        new AbortController().signal,
        readyEpoch,
      );
      const settled = result.then(
        (bytes) => ({ ok: true as const, bytes }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      await vi.advanceTimersByTimeAsync(2_600);
      assert.deepEqual(cancels, []);
      await vi.advanceTimersByTimeAsync(2_600);
      const outcome = await settled;
      assert.equal(outcome.ok, true);
      if (!outcome.ok) throw outcome.error;
      assert.deepEqual(new Uint8Array(outcome.bytes), new Uint8Array([9, 8]));
      assert.deepEqual(cancels, []);
    } finally {
      viewer.close();
    }
  }

  vi.useRealTimers();
});

test('prepared owner active-transfer hard bound still times out without body progress', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'f'.repeat(64);
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  let sawCancel = false;
  const originalSend = b.send.bind(b);
  b.send = (data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { type?: string };
        if (parsed.type === 'cancel') sawCancel = true;
      } catch { /* ignore */ }
    }
    return originalSend(data);
  };
  attach(viewer, 'owner', b);
  a.onmessage = (event) => {
    if (typeof event.data !== 'string') return;
    const request = JSON.parse(event.data) as { type?: string; requestId?: string };
    if (request.type !== 'request' || typeof request.requestId !== 'string') return;
    const requestId = request.requestId;
    a.send(JSON.stringify({ v: 1, type: 'pending', requestId, ownerFillQueueDepth: 0 }));
    a.send(JSON.stringify({ v: 1, type: 'response', requestId, byteLength: 2 }));
    a.send(encodeSegmentChunk(requestId, new Uint8Array([1])));
  };
  try {
    a.send(JSON.stringify({
      v: 1,
      type: 'hello',
      demandFill: true,
      cooperativeLoad: true,
      preparedSplit: true,
      preparedReadyEpoch: readyEpoch,
    }));
    await vi.advanceTimersByTimeAsync(0);
    const timedOut = assert.rejects(
      viewer.requestCooperativeOrigin('owner', 'seg_hard_bound.m4s', new AbortController().signal, readyEpoch),
      /timed out/,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(sawCancel, false);
    await vi.advanceTimersByTimeAsync(25_100);
    await timedOut;
    assert.equal(sawCancel, true);
  } finally {
    viewer.close();
    vi.useRealTimers();
  }
});

test('unprepared demand keeps discovery idle after response (no active-transfer extend)', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 2_500 });
  const [a, b] = connectedChannels();
  attach(receiver, 'seed', b);
  a.send(JSON.stringify({ v: 1, type: 'hello', demandFill: true }));
  await vi.advanceTimersByTimeAsync(0);
  a.onmessage = (event) => {
    if (typeof event.data !== 'string') return;
    const request = JSON.parse(event.data) as { type?: string; requestId?: string };
    if (request.type !== 'request' || typeof request.requestId !== 'string') return;
    const requestId = request.requestId;
    a.send(JSON.stringify({ v: 1, type: 'response', requestId, byteLength: 2 }));
    a.send(encodeSegmentChunk(requestId, new Uint8Array([1])));
    setTimeout(() => {
      a.send(encodeSegmentChunk(requestId, new Uint8Array([2])));
      a.send(JSON.stringify({ v: 1, type: 'complete', requestId }));
    }, 5_000);
  };
  try {
    const timedOut = assert.rejects(
      receiver.request('seed', 'unprepared-gap', { allowOrigin: true, timeoutMs: 2_500 }),
      /timed out/,
    );
    await vi.advanceTimersByTimeAsync(2_600);
    await timedOut;
  } finally {
    receiver.close();
    vi.useRealTimers();
  }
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

test('preparedSplit hello stays backwards-compatible and gates readiness by opaque epoch', async () => {
  const epoch = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  const local = new PeerSegmentTransport();
  const remote = new PeerSegmentTransport();
  const [left, right] = connectedChannels();
  local.setPreparedSplitHello({ enabled: true, readyEpoch: null });
  remote.setPreparedSplitHello({ enabled: true, readyEpoch: epoch });
  attach(local, 'remote', left);
  attach(remote, 'local', right);
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.deepEqual(local.availableCooperativePeers(), ['remote']);
  // Remote already advertised this epoch; local ownership still waits on its own ready gate.
  assert.deepEqual(local.availablePreparedSplitPeers(epoch), ['remote']);
  assert.deepEqual(remote.availablePreparedSplitPeers(epoch), []);
  local.setPreparedSplitHello({ enabled: true, readyEpoch: epoch });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.deepEqual(remote.availablePreparedSplitPeers(epoch), ['local']);
  assert.deepEqual(local.availablePreparedSplitPeers(other), []);
  // Legacy hello without preparedSplit never joins the ready set.
  injectControl(right, { type: 'hello', demandFill: true, cooperativeLoad: true });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.deepEqual(local.availablePreparedSplitPeers(epoch), []);
  assert.deepEqual(local.availableCooperativePeers(), ['remote']);
  // Reconnect / detach clears readiness.
  local.detachPeer('remote');
  assert.deepEqual(local.availablePreparedSplitPeers(epoch), []);
  local.close();
  remote.close();
});

test('fixed-seed preparedReadyEpoch requires exact mutual equality; mixed versions stay unmatched', async () => {
  const body = 'c'.repeat(64);
  const alternating = body;
  const fixed = `fixed-seed-v2:${body}`;
  const legacyV1 = `fixed-seed-v1:${body}`;
  const fixedLocal = new PeerSegmentTransport();
  const alternatingRemote = new PeerSegmentTransport();
  const [left, right] = connectedChannels();
  fixedLocal.setPreparedSplitHello({ enabled: true, readyEpoch: fixed });
  alternatingRemote.setPreparedSplitHello({ enabled: true, readyEpoch: alternating });
  attach(fixedLocal, 'remote', left);
  attach(alternatingRemote, 'local', right);
  await new Promise((resolve) => queueMicrotask(resolve));
  // Callers always pass the local ready epoch (Web.tsx / isPreparedOwnerCurrent).
  // Exact == against the peer's advertised epoch: mixed fixed↔alternating stays unmatched.
  assert.deepEqual(fixedLocal.availablePreparedSplitPeers(fixed), []);
  assert.deepEqual(alternatingRemote.availablePreparedSplitPeers(alternating), []);
  // Android lab v1 vs browser v2: same body, different prefix → unmatched (no unilateral election).
  alternatingRemote.setPreparedSplitHello({ enabled: true, readyEpoch: legacyV1 });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.deepEqual(fixedLocal.availablePreparedSplitPeers(fixed), []);
  assert.deepEqual(alternatingRemote.availablePreparedSplitPeers(legacyV1), []);
  // Mutual fixed-seed still negotiates on the prefixed epoch.
  alternatingRemote.setPreparedSplitHello({ enabled: true, readyEpoch: fixed });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.deepEqual(fixedLocal.availablePreparedSplitPeers(fixed), ['remote']);
  assert.deepEqual(alternatingRemote.availablePreparedSplitPeers(fixed), ['local']);
  // Peer loss clears readiness (fallback callers see empty ready set).
  fixedLocal.detachPeer('remote');
  assert.deepEqual(fixedLocal.availablePreparedSplitPeers(fixed), []);
  fixedLocal.close();
  alternatingRemote.close();
});

test('a stable prepared owner may finish explicit pending past six seconds', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'd'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  owner.setProvider((_key, options) => {
    options.onPending(1);
    return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(8).buffer), 7500));
  });
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const request = viewer.requestCooperativeOrigin('owner', 'seg_00002.m4s', new AbortController().signal, readyEpoch);
    await vi.advanceTimersByTimeAsync(7_600);
    assert.deepEqual(new Uint8Array(await request), Uint8Array.of(8));
  } finally {
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('verified prepared owner admitted fill may complete within 30s after pending', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const fills: Array<Record<string, unknown>> = [];
  const info = vi.spyOn(console, 'info').mockImplementation((event: unknown, details?: unknown) => {
    if (String(event).includes('prepared-owner:admitted-fill') && typeof details === 'string') {
      fills.push(JSON.parse(details) as Record<string, unknown>);
    }
  });
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'e'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  owner.setProvider((_key, options) => {
    options.onPending(1);
    // Past the old 11s prepared demand cap; still inside the 30s admitted budget.
    return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(9).buffer), 25_000));
  });
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const request = viewer.requestCooperativeOrigin('owner', 'seg_00003.m4s', new AbortController().signal, readyEpoch, 3);
    await vi.advanceTimersByTimeAsync(25_100);
    assert.deepEqual(new Uint8Array(await request), Uint8Array.of(9));
    assert.equal(fills[0]?.outcome, 'armed');
    assert.equal(fills[0]?.ordinal, 3);
    assert.equal(fills[0]?.ownerFillQueueDepth, 1);
    assert.equal(typeof fills[0]?.elapsedMs, 'number');
    assert.equal(typeof fills[0]?.queueDepth, 'number');
    assert.equal(fills.at(-1)?.outcome, 'complete');
    assert.equal(fills.at(-1)?.ordinal, 3);
  } finally {
    info.mockRestore();
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('verified prepared owner admitted fill times out at 30s without payload progress', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const fills: Array<Record<string, unknown>> = [];
  const info = vi.spyOn(console, 'info').mockImplementation((event: unknown, details?: unknown) => {
    if (String(event).includes('prepared-owner:admitted-fill') && typeof details === 'string') {
      fills.push(JSON.parse(details) as Record<string, unknown>);
    }
  });
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'f'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  // Hang past the viewer admitted budget without racing the serve abort path.
  owner.setProvider((_key, options) => {
    options.onPending(2);
    return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(1).buffer), 40_000));
  });
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const timedOut = assert.rejects(
      viewer.requestCooperativeOrigin('owner', 'seg_00005.m4s', new AbortController().signal, readyEpoch, 5),
      /origin acquisition timed out/,
    );
    await vi.advanceTimersByTimeAsync(29_500);
    await vi.advanceTimersByTimeAsync(600);
    await timedOut;
    assert.equal(fills[0]?.outcome, 'armed');
    assert.equal(fills[0]?.ownerFillQueueDepth, 2);
    assert.equal(fills.at(-1)?.outcome, 'timeout');
    assert.equal(fills.at(-1)?.ordinal, 5);
  } finally {
    info.mockRestore();
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('nonprepared cooperative origin keeps the short six-second demand budget', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const seed = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  seed.setProvider((_key, options) => {
    options.onPending(1);
    return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(1).buffer), 20_000));
  });
  attach(seed, 'viewer', a);
  attach(viewer, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const timedOut = assert.rejects(
      viewer.requestCooperativeOrigin('seed', 'seg_legacy.m4s', new AbortController().signal),
      /origin acquisition timed out/,
    );
    await vi.advanceTimersByTimeAsync(6_050);
    await timedOut;
  } finally {
    seed.close(); viewer.close(); vi.useRealTimers();
  }
});

test('legacy or invalid ownerFillQueueDepth keeps the short prepared demand budget', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const readyEpoch = 'b'.repeat(64);
  const cases: Array<{ label: string; onPending: (cb: (depth?: number) => void) => void }> = [
    { label: 'missing', onPending: (cb) => cb() },
    { label: 'deeper', onPending: (cb) => cb(3) },
    { label: 'invalid-high', onPending: (cb) => cb(33) },
    { label: 'invalid-negative', onPending: (cb) => cb(-1) },
  ];
  for (const entry of cases) {
    const [a, b] = connectedChannels();
    const owner = new PeerSegmentTransport();
    const viewer = new PeerSegmentTransport();
    owner.setPreparedSplitHello({ enabled: true, readyEpoch });
    viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
    owner.setProvider((_key, options) => {
      entry.onPending(options.onPending);
      return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(1).buffer), 20_000));
    });
    attach(owner, 'viewer', a);
    attach(viewer, 'owner', b);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const timedOut = assert.rejects(
        viewer.requestCooperativeOrigin('owner', `seg_${entry.label}.m4s`, new AbortController().signal, readyEpoch),
        /origin acquisition timed out/,
      );
      await vi.advanceTimersByTimeAsync(6_050);
      await timedOut;
    } finally {
      owner.close(); viewer.close();
    }
  }
  vi.useRealTimers();
});

test('prepared-owner first-pending logs sanitized depth decision without ids', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const decisions: Array<Record<string, unknown>> = [];
  const info = vi.spyOn(console, 'info').mockImplementation((event: unknown, details?: unknown) => {
    if (String(event).includes('prepared-owner:first-pending') && typeof details === 'string') {
      decisions.push(JSON.parse(details) as Record<string, unknown>);
    }
  });
  const readyEpoch = '7'.repeat(64);
  const cases: Array<{ depth?: number; decision: string; providerDepth: number | string; ordinal: number }> = [
    { depth: 1, decision: 'accepted', providerDepth: 1, ordinal: 4 },
    { depth: undefined, decision: 'rejected', providerDepth: 'missing', ordinal: 5 },
    { depth: 3, decision: 'rejected', providerDepth: 3, ordinal: 6 },
    { depth: 33, decision: 'rejected', providerDepth: 'invalid', ordinal: 7 },
  ];
  try {
    for (const entry of cases) {
      const [a, b] = connectedChannels();
      const owner = new PeerSegmentTransport();
      const viewer = new PeerSegmentTransport();
      owner.setPreparedSplitHello({ enabled: true, readyEpoch });
      viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
      owner.setProvider((_key, options) => {
        options.onPending(entry.depth);
        return new Promise(() => { /* hang; only the first-pending decision is under test */ });
      });
      attach(owner, 'viewer', a);
      attach(viewer, 'owner', b);
      try {
        await vi.advanceTimersByTimeAsync(0);
        void viewer.requestCooperativeOrigin(
          'owner',
          `seg_diag_${entry.ordinal}.m4s`,
          new AbortController().signal,
          readyEpoch,
          entry.ordinal,
        ).catch(() => undefined);
        await vi.advanceTimersByTimeAsync(20);
      } finally {
        owner.close(); viewer.close();
      }
    }
    assert.equal(decisions.length, 4);
    for (let i = 0; i < cases.length; i += 1) {
      assert.equal(decisions[i]?.decision, cases[i]!.decision);
      assert.equal(decisions[i]?.providerDepth, cases[i]!.providerDepth);
      assert.equal(decisions[i]?.ordinal, cases[i]!.ordinal);
      assert.equal('key' in (decisions[i] ?? {}), false);
      assert.equal('url' in (decisions[i] ?? {}), false);
      assert.equal('requestId' in (decisions[i] ?? {}), false);
      assert.equal('peerId' in (decisions[i] ?? {}), false);
    }
  } finally {
    info.mockRestore();
    vi.useRealTimers();
  }
});

test('provider pending JSON carries admitted exact-key ownerFillQueueDepth', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'c'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  const pendings: Array<Record<string, unknown>> = [];
  const originalSend = a.send.bind(a);
  a.send = (data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        if (parsed.type === 'pending') pendings.push(parsed);
      } catch { /* ignore */ }
    }
    return originalSend(data);
  };
  owner.setProvider((_key, options) => {
    options.onPending(1);
    return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(4).buffer), 100));
  });
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const request = viewer.requestCooperativeOrigin('owner', 'seg_depth.m4s', new AbortController().signal, readyEpoch);
    await vi.advanceTimersByTimeAsync(150);
    assert.deepEqual(new Uint8Array(await request), Uint8Array.of(4));
    assert.equal(pendings[0]?.ownerFillQueueDepth, 1);
  } finally {
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('repeated pending cannot renew the verified-owner thirty-second admitted budget', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'a'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  let requestId: string | null = null;
  owner.setProvider((_key, options) => {
    options.onPending(1);
    return new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(1).buffer), 60_000));
  });
  const originalSend = a.send.bind(a);
  a.send = (data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { type?: string; requestId?: string };
        if (parsed.type === 'pending' && typeof parsed.requestId === 'string') requestId = parsed.requestId;
      } catch { /* ignore */ }
    }
    return originalSend(data);
  };
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const timedOut = assert.rejects(
      viewer.requestCooperativeOrigin('owner', 'seg_00007.m4s', new AbortController().signal, readyEpoch),
      /origin acquisition timed out/,
    );
    await vi.advanceTimersByTimeAsync(100);
    assert.ok(requestId);
    // Spurious second pending must not re-arm the 30s acquisition window.
    a.other?.onmessage?.(new MessageEvent('message', {
      data: JSON.stringify({ v: 1, type: 'pending', requestId, ownerFillQueueDepth: 1 }),
    }));
    await vi.advanceTimersByTimeAsync(20_000);
    a.other?.onmessage?.(new MessageEvent('message', {
      data: JSON.stringify({ v: 1, type: 'pending', requestId, ownerFillQueueDepth: 1 }),
    }));
    await vi.advanceTimersByTimeAsync(10_100);
    await timedOut;
  } finally {
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('prepared header budget extends for draining egress and sole-owner service wait within 8s', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'd'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  // Sole validated prepared owner: one bounded ≤8s header wait for late ready.
  owner.setProvider(() => new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(4).buffer), 4_100)));
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const signal = new AbortController().signal;
    const soleLate = viewer.requestCooperativeOrigin('owner', 'seg_00002.m4s', signal, readyEpoch);
    await vi.advanceTimersByTimeAsync(4_200);
    assert.deepEqual(new Uint8Array(await soleLate), Uint8Array.of(4));

    // Still silent past the 8s ceiling → header timeout (no blanket relax).
    owner.setProvider(() => new Promise(() => { /* hang */ }));
    const pastCeiling = assert.rejects(
      viewer.requestCooperativeOrigin('owner', 'seg_00003.m4s', signal, readyEpoch),
      /timed out/,
    );
    await vi.advanceTimersByTimeAsync(8_100);
    await pastCeiling;

    // Egress drain still extends within the same 8s ceiling.
    owner.setProvider(() => new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(5).buffer), 4_100)));
    b.bufferedAmount = 100 * 1024;
    const progressing = viewer.requestCooperativeOrigin('owner', 'seg_00004.m4s', signal, readyEpoch);
    await vi.advanceTimersByTimeAsync(500);
    b.bufferedAmount = 50 * 1024;
    await vi.advanceTimersByTimeAsync(3_700);
    assert.deepEqual(new Uint8Array(await progressing), Uint8Array.of(5));
  } finally {
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('non-prepared cooperative origin keeps the short header timeout without sole-owner grace', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const seed = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  seed.setProvider(() => new Promise(resolve => setTimeout(() => resolve(Uint8Array.of(1).buffer), 4_100)));
  attach(seed, 'viewer', a);
  attach(viewer, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const timedOut = assert.rejects(
      viewer.requestCooperativeOrigin('seed', 'seg_legacy_header.m4s', new AbortController().signal),
      /timed out/,
    );
    await vi.advanceTimersByTimeAsync(3_510);
    await timedOut;
  } finally {
    seed.close(); viewer.close(); vi.useRealTimers();
  }
});

test('clearing an exact prepared owner readiness cancels an already admitted request', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const [a, b] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = 'd'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  owner.setProvider((_key, options) => {
    options.onPending();
    return new Promise(resolve => options.signal.addEventListener('abort', () => resolve(null), { once: true }));
  });
  attach(owner, 'viewer', a);
  attach(viewer, 'owner', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const invalidated = assert.rejects(
      viewer.requestCooperativeOrigin('owner', 'seg_00002.m4s', new AbortController().signal, readyEpoch),
      { name: 'AbortError' },
    );
    await vi.advanceTimersByTimeAsync(100);
    const readyUpdates: string[][] = [];
    const unobserve = viewer.observePreparedReadiness(() => {
      readyUpdates.push(viewer.availablePreparedSplitPeers(readyEpoch));
    });
    owner.setPreparedSplitHello({ enabled: true, readyEpoch: null });
    await vi.advanceTimersByTimeAsync(0);
    await invalidated;
    assert.deepEqual(readyUpdates, [[]]);
    unobserve();
  } finally {
    owner.close(); viewer.close(); vi.useRealTimers();
  }
});

test('verified prepared cooperative request carries ownerWaitBudgetMs from remaining expiry', async () => {
  const [reqCh, provCh] = connectedChannels();
  const viewer = new PeerSegmentTransport();
  const owner = new PeerSegmentTransport();
  const readyEpoch = '1'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  const requests: Array<Record<string, unknown>> = [];
  const originalSend = reqCh.send.bind(reqCh);
  reqCh.send = (data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      if (parsed.type === 'request') requests.push(parsed);
    }
    return originalSend(data);
  };
  owner.setProvider(() => Uint8Array.of(1).buffer);
  attach(viewer, 'owner', reqCh);
  attach(owner, 'viewer', provCh);
  await new Promise((resolve) => queueMicrotask(resolve));
  await viewer.requestCooperativeOrigin('owner', 'seg_budget.m4s', new AbortController().signal, readyEpoch);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.allowOrigin, true);
  const budget = requests[0]?.ownerWaitBudgetMs;
  assert.equal(typeof budget, 'number');
  assert.ok((budget as number) >= 1 && (budget as number) <= 6_000);

  requests.length = 0;
  await viewer.requestCooperativeOrigin('owner', 'seg_no_epoch.m4s', new AbortController().signal);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.ownerWaitBudgetMs, undefined);
  owner.close();
  viewer.close();
});

test('authorized lease converts ownerWaitBudgetMs to local monotonic deadline at receipt', async () => {
  const { vi } = await import('vitest');
  const now = vi.spyOn(performance, 'now').mockReturnValue(10_000);
  const [provCh, reqCh] = connectedChannels();
  const owner = new PeerSegmentTransport();
  const viewer = new PeerSegmentTransport();
  const readyEpoch = '2'.repeat(64);
  owner.setPreparedSplitHello({ enabled: true, readyEpoch });
  viewer.setPreparedSplitHello({ enabled: true, readyEpoch });
  const seen: Array<{ deadline?: number; local?: boolean }> = [];
  owner.setProvider((_key, options) => {
    // Origin-miss peek: deadline applies only on the allowOrigin provide.
    if (!options.allowOrigin) return null;
    seen.push({ deadline: options.ownerDemandDeadlineAt, local: options.ownerDemandLocal });
    options.onPending(1);
    return Uint8Array.of(2).buffer;
  });
  attach(owner, 'viewer', provCh);
  attach(viewer, 'owner', reqCh);
  await new Promise((resolve) => queueMicrotask(resolve));

  // Crafted relative budget on the real serve path (same-key authorized lease).
  provCh.onmessage?.(new MessageEvent('message', {
    data: JSON.stringify({
      v: 1,
      type: 'request',
      requestId: 'a'.repeat(32),
      key: 'seg_wire.m4s',
      allowOrigin: true,
      ownerWaitBudgetMs: 1_500,
    }),
  }));
  await new Promise((resolve) => queueMicrotask(resolve));
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(seen[0]?.deadline, 11_500);
  assert.equal(seen[0]?.local, false);

  // Absent budget stays current (no invented deadline).
  seen.length = 0;
  provCh.onmessage?.(new MessageEvent('message', {
    data: JSON.stringify({
      v: 1,
      type: 'request',
      requestId: 'b'.repeat(32),
      key: 'seg_absent.m4s',
      allowOrigin: true,
    }),
  }));
  await new Promise((resolve) => queueMicrotask(resolve));
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(seen[0]?.deadline, undefined);
  assert.equal(seen[0]?.local, undefined);

  // Unauthorized / non-matching ready: ignore wire budget.
  seen.length = 0;
  owner.setPreparedSplitHello({ enabled: true, readyEpoch: null });
  await new Promise((resolve) => queueMicrotask(resolve));
  provCh.onmessage?.(new MessageEvent('message', {
    data: JSON.stringify({
      v: 1,
      type: 'request',
      requestId: 'c'.repeat(32),
      key: 'seg_unauth.m4s',
      allowOrigin: true,
      ownerWaitBudgetMs: 2_000,
    }),
  }));
  await new Promise((resolve) => queueMicrotask(resolve));
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(seen[0]?.deadline, undefined);
  now.mockRestore();
  owner.close();
  viewer.close();
});

test('prepared ordinal admitter starts earlier ready body before remainder of later on one channel', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({
    chunkSize: 16 * 1024,
    highWaterMark: 48 * 1024,
    lowWaterMark: 16 * 1024,
  });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  a.accumulateBufferedAmount = true;
  b.accumulateBufferedAmount = true;

  const laterKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00020.m4s';
  const earlierKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00019.m4s';
  const laterBody = new Uint8Array(160 * 1024).fill(7);
  const earlierBody = new Uint8Array(48 * 1024).fill(3);
  const providerCalls = new Map<string, number>();
  let releaseEarlier: (() => void) | null = null;
  const earlierReady = new Promise<void>((resolve) => { releaseEarlier = resolve; });

  seed.setProvider(async (key) => {
    providerCalls.set(key, (providerCalls.get(key) ?? 0) + 1);
    if (key === laterKey) return laterBody.buffer.slice(0);
    if (key === earlierKey) {
      await earlierReady;
      return earlierBody.buffer.slice(0);
    }
    return null;
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);

  try {
    await vi.advanceTimersByTimeAsync(0);
    const laterReq = receiver.request('seed', laterKey, { timeoutMs: 30_000 });
    // Let later acquire and admit the response plus at least one body chunk.
    await vi.advanceTimersByTimeAsync(50);

    const laterResponse = a.sendLog.find((entry) => entry.kind === 'control' && entry.type === 'response');
    assert.ok(laterResponse?.requestId, 'later response should enqueue first');
    const laterId = laterResponse!.requestId!;
    const laterBinaryBefore = a.sendLog.filter((entry) => entry.kind === 'binary' && entry.requestId === laterId).length;
    assert.ok(laterBinaryBefore >= 1, 'later body should begin enqueue before earlier is ready');

    // Above lowWaterMark, below highWaterMark: earlier may admit; later prepared must wait.
    a.bufferedAmount = 24 * 1024;

    const earlierReq = receiver.request('seed', earlierKey, { timeoutMs: 30_000 });
    releaseEarlier?.();

    let earlierId: string | undefined;
    let earlierFirstBinaryAt = -1;
    const laterBinaryAtEarlierReady = a.sendLog.filter((entry) => entry.kind === 'binary' && entry.requestId === laterId).length;

    for (let step = 0; step < 500 && earlierFirstBinaryAt < 0; step += 1) {
      await vi.advanceTimersByTimeAsync(10);
      const earlierResponseIndex = a.sendLog.findIndex((entry) => (
        entry.kind === 'control'
        && entry.type === 'response'
        && entry.requestId
        && entry.requestId !== laterId
      ));
      if (earlierResponseIndex < 0) continue;
      earlierId = a.sendLog[earlierResponseIndex]!.requestId!;
      earlierFirstBinaryAt = a.sendLog.findIndex((row, rowIndex) => (
        rowIndex > earlierResponseIndex && row.kind === 'binary' && row.requestId === earlierId
      ));
      if (earlierFirstBinaryAt >= 0) {
        const between = a.sendLog.slice(earlierResponseIndex + 1, earlierFirstBinaryAt);
        assert.equal(
          between.some((row) => row.kind === 'binary' && row.requestId === laterId),
          false,
          'later remainder must not enqueue between earlier response and earlier first chunk',
        );
        const laterBinaryNow = a.sendLog.filter((entry) => entry.kind === 'binary' && entry.requestId === laterId).length;
        assert.equal(
          laterBinaryNow,
          laterBinaryAtEarlierReady,
          'later remainder must stay paused above low water while earlier body starts',
        );
      }
    }

    assert.ok(earlierId, 'earlier response must be admitted after it is ready');
    assert.ok(earlierFirstBinaryAt >= 0, 'earlier body must start after its response');

    // Drain + finish both bodies; acquired buffers are retained (one provider call each).
    const drain = setInterval(() => {
      a.bufferedAmount = Math.max(0, a.bufferedAmount - 8 * 1024);
      b.bufferedAmount = Math.max(0, b.bufferedAmount - 8 * 1024);
    }, 10);
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      const [laterReceived, earlierReceived] = await Promise.all([laterReq, earlierReq]);
      assert.deepEqual(new Uint8Array(laterReceived), laterBody);
      assert.deepEqual(new Uint8Array(earlierReceived), earlierBody);
      assert.equal(providerCalls.get(laterKey), 1);
      assert.equal(providerCalls.get(earlierKey), 1);
    } finally {
      clearInterval(drain);
    }
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('prepared response header can move ahead of earlier-ordinal body at high water', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({
    chunkSize: 16 * 1024,
    highWaterMark: 48 * 1024,
    lowWaterMark: 16 * 1024,
  });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  a.accumulateBufferedAmount = true;
  b.accumulateBufferedAmount = true;

  const earlierKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00010.m4s';
  const laterKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00011.m4s';
  const earlierBody = new Uint8Array(96 * 1024).fill(2);
  const laterBody = new Uint8Array(16 * 1024).fill(5);
  let releaseLater: (() => void) | null = null;
  const laterReady = new Promise<void>((resolve) => { releaseLater = resolve; });

  seed.setProvider(async (key) => {
    if (key === earlierKey) return earlierBody.buffer.slice(0);
    if (key === laterKey) {
      await laterReady;
      return laterBody.buffer.slice(0);
    }
    return null;
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);

  try {
    await vi.advanceTimersByTimeAsync(0);
    const earlierReq = receiver.request('seed', earlierKey, { timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(50);

    const earlierResponse = a.sendLog.find((entry) => entry.kind === 'control' && entry.type === 'response');
    assert.ok(earlierResponse?.requestId, 'earlier response should send first');
    const earlierId = earlierResponse!.requestId!;
    const earlierBinaryBefore = a.sendLog.filter((entry) => entry.kind === 'binary' && entry.requestId === earlierId).length;
    assert.ok(earlierBinaryBefore >= 1, 'earlier body should begin before later is ready');

    // Mid-band: earlier body may still admit at high water; later body would be low-water gated,
    // but a validated later response may use high water and outrank the older body remainder.
    a.bufferedAmount = 24 * 1024;

    const laterReq = receiver.request('seed', laterKey, { timeoutMs: 30_000 });
    releaseLater?.();

    let laterResponseIndex = -1;
    for (let step = 0; step < 500 && laterResponseIndex < 0; step += 1) {
      await vi.advanceTimersByTimeAsync(10);
      laterResponseIndex = a.sendLog.findIndex((entry) => (
        entry.kind === 'control'
        && entry.type === 'response'
        && entry.requestId
        && entry.requestId !== earlierId
      ));
    }
    assert.ok(laterResponseIndex >= 0, 'later response must be admitted under high water');

    // Hold mid-band so earlier body can continue after the header slips in; later body stays
    // low-water gated. Earlier remainder after the later response proves the header cut ahead.
    for (let step = 0; step < 50; step += 1) {
      await vi.advanceTimersByTimeAsync(10);
      const earlierAfter = a.sendLog
        .slice(laterResponseIndex + 1)
        .some((entry) => entry.kind === 'binary' && entry.requestId === earlierId);
      if (earlierAfter) break;
    }
    assert.equal(
      a.sendLog
        .slice(laterResponseIndex + 1)
        .some((entry) => entry.kind === 'binary' && entry.requestId === earlierId),
      true,
      'later response must move ahead of the earlier-ordinal body remainder',
    );

    const drain = setInterval(() => {
      a.bufferedAmount = Math.max(0, a.bufferedAmount - 8 * 1024);
      b.bufferedAmount = Math.max(0, b.bufferedAmount - 8 * 1024);
    }, 10);
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      const [earlierReceived, laterReceived] = await Promise.all([earlierReq, laterReq]);
      assert.deepEqual(new Uint8Array(earlierReceived), earlierBody);
      assert.deepEqual(new Uint8Array(laterReceived), laterBody);
    } finally {
      clearInterval(drain);
    }
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('prepared complete never overtakes its own body or leaps earlier-ordinal bodies', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({
    chunkSize: 16 * 1024,
    highWaterMark: 48 * 1024,
    lowWaterMark: 16 * 1024,
  });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  a.accumulateBufferedAmount = true;
  b.accumulateBufferedAmount = true;

  const earlierKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00030.m4s';
  const laterKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00031.m4s';
  const earlierBody = new Uint8Array(64 * 1024).fill(4);
  const laterBody = new Uint8Array(32 * 1024).fill(8);

  seed.setProvider(async (key) => {
    if (key === earlierKey) return earlierBody.buffer.slice(0);
    if (key === laterKey) return laterBody.buffer.slice(0);
    return null;
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);

  try {
    await vi.advanceTimersByTimeAsync(0);
    // Congest so both serves enqueue waiters; complete must not use the response boost.
    a.bufferedAmount = 40 * 1024;
    const earlierReq = receiver.request('seed', earlierKey, { timeoutMs: 30_000 });
    const laterReq = receiver.request('seed', laterKey, { timeoutMs: 30_000 });

    const drain = setInterval(() => {
      a.bufferedAmount = Math.max(0, a.bufferedAmount - 4 * 1024);
      b.bufferedAmount = Math.max(0, b.bufferedAmount - 4 * 1024);
    }, 10);
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      const [earlierReceived, laterReceived] = await Promise.all([earlierReq, laterReq]);
      assert.deepEqual(new Uint8Array(earlierReceived), earlierBody);
      assert.deepEqual(new Uint8Array(laterReceived), laterBody);

      const byRequest = new Map<string, FakeSendRecord[]>();
      for (const entry of a.sendLog) {
        if (!entry.requestId) continue;
        const list = byRequest.get(entry.requestId) ?? [];
        list.push(entry);
        byRequest.set(entry.requestId, list);
      }
      assert.ok(byRequest.size >= 2, 'both requestIds should appear on the wire');
      for (const frames of byRequest.values()) {
        const responseAt = frames.findIndex((row) => row.kind === 'control' && row.type === 'response');
        const completeAt = frames.findIndex((row) => row.kind === 'control' && row.type === 'complete');
        const binaries = frames
          .map((row, index) => ({ row, index }))
          .filter(({ row }) => row.kind === 'binary');
        assert.ok(responseAt >= 0, 'each serve needs a response');
        assert.ok(completeAt >= 0, 'each serve needs a complete');
        assert.ok(binaries.length > 0, 'each serve needs body frames');
        assert.ok(responseAt < binaries[0]!.index, 'response before first body');
        assert.ok(binaries.every(({ index }) => index < completeAt), 'complete never overtakes own body');
      }

      const earlierId = a.sendLog.find((entry) => entry.kind === 'control' && entry.type === 'response')?.requestId;
      assert.ok(earlierId);
      const laterId = [...byRequest.keys()].find((id) => id !== earlierId);
      assert.ok(laterId);
      const laterCompleteIndex = a.sendLog.findIndex((entry) => (
        entry.kind === 'control' && entry.type === 'complete' && entry.requestId === laterId
      ));
      const earlierLastBinaryIndex = a.sendLog.reduce((last, entry, index) => (
        entry.kind === 'binary' && entry.requestId === earlierId ? index : last
      ), -1);
      assert.ok(laterCompleteIndex > earlierLastBinaryIndex, 'later complete must not leap earlier body');
    } finally {
      clearInterval(drain);
    }
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('nonprepared outbound stays on legacy high-water path without ordinal waiter reorder', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({
    chunkSize: 16 * 1024,
    highWaterMark: 48 * 1024,
    lowWaterMark: 16 * 1024,
  });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  a.accumulateBufferedAmount = true;

  const firstKey = 'cache-only-first';
  const secondKey = 'cache-only-second';
  const firstBody = new Uint8Array(32 * 1024).fill(1);
  const secondBody = new Uint8Array(16 * 1024).fill(9);

  seed.setProvider(async (key) => {
    if (key === firstKey) return firstBody.buffer.slice(0);
    if (key === secondKey) return secondBody.buffer.slice(0);
    return null;
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);

  try {
    await vi.advanceTimersByTimeAsync(0);
    // Mid-band: prepared later bodies would be low-water gated, but nonprepared frames
    // still use independent high-water loops (no ordinal waiter / response boost).
    a.bufferedAmount = 24 * 1024;
    const firstReq = receiver.request('seed', firstKey, { timeoutMs: 30_000 });
    const secondReq = receiver.request('seed', secondKey, { timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(200);

    const responses = a.sendLog.filter((entry) => entry.kind === 'control' && entry.type === 'response');
    assert.equal(responses.length, 2, 'both nonprepared responses admit at high water without ordinal gating');
    assert.ok(
      a.sendLog.some((entry) => entry.kind === 'binary'),
      'nonprepared bodies also progress under the legacy high-water loop',
    );

    a.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(5_000);
    assert.deepEqual(new Uint8Array(await firstReq), firstBody);
    assert.deepEqual(new Uint8Array(await secondReq), secondBody);
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('allowOrigin owner fill defers CDN until movie DC drains below low water', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({
    highWaterMark: 48 * 1024,
    lowWaterMark: 16 * 1024,
  });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  const payload = new Uint8Array([9, 8, 7]);
  let originCalls = 0;
  seed.setProvider((_key, options) => {
    // Cache-only peek must miss so the low-water origin defer still applies.
    if (!options.allowOrigin) return null;
    originCalls += 1;
    return payload.buffer.slice(0);
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    // Above high water: origin fill must wait (legacy gate already covered this band).
    a.bufferedAmount = 64 * 1024;
    const result = receiver.request('seed', '/api/prepared-renditions/abC123_-/scope/1/seg_00422.m4s', {
      allowOrigin: true,
      timeoutMs: 30_000,
      demandTimeoutMs: 30_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(originCalls, 0, 'CDN must not start while bufferedAmount stays above high water');
    // Between low and high (83271 t124-class ~147 KiB with defaults): still defer.
    // Earliest-ready prepared admits keep high-water in sendWithCapacity; origin fill uses low-water.
    a.bufferedAmount = 32 * 1024;
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(originCalls, 0, 'CDN must not start while bufferedAmount stays between low and high water');
    a.bufferedAmount = 8 * 1024;
    await vi.advanceTimersByTimeAsync(50);
    assert.equal(originCalls, 1, 'owner fill starts once the movie DC drains to low water');
    assert.deepEqual(new Uint8Array(await result), payload);
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('allowOrigin ready tip cache hit skips outbound defer while speculative miss stays gated (88295)', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({
    highWaterMark: 48 * 1024,
    lowWaterMark: 16 * 1024,
  });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  a.accumulateBufferedAmount = true;
  const tipKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00390.m4s';
  const laterKey = '/api/prepared-renditions/abC123_-/scope/1/seg_00408.m4s';
  const tipBody = new Uint8Array([3, 9, 0]);
  const laterBody = new Uint8Array([4, 0, 8]);
  const cache = new Map<string, ArrayBuffer>([[tipKey, tipBody.buffer.slice(0)]]);
  let tipOriginCalls = 0;
  let laterOriginCalls = 0;
  seed.setProvider((key, options) => {
    const hit = cache.get(key);
    if (!options.allowOrigin) return hit ? hit.slice(0) : null;
    if (key === tipKey) {
      tipOriginCalls += 1;
      return tipBody.buffer.slice(0);
    }
    if (key === laterKey) {
      laterOriginCalls += 1;
      return laterBody.buffer.slice(0);
    }
    return null;
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    // Mid-band congestion: later speculative CDN must wait; tip is already cached.
    a.bufferedAmount = 32 * 1024;
    const laterReq = receiver.request('seed', laterKey, {
      allowOrigin: true,
      timeoutMs: 30_000,
      demandTimeoutMs: 30_000,
    });
    const tipReq = receiver.request('seed', tipKey, {
      allowOrigin: true,
      timeoutMs: 30_000,
      demandTimeoutMs: 30_000,
    });
    await vi.advanceTimersByTimeAsync(200);
    assert.equal(laterOriginCalls, 0, 'speculative later CDN stays behind low-water defer');
    assert.equal(tipOriginCalls, 0, 'ready tip must not open a duplicate origin range');
    const tipResponse = a.sendLog.find((entry) => entry.kind === 'control' && entry.type === 'response');
    assert.ok(tipResponse, 'tip cache hit must announce response above low water');
    // Drain so SCTP capacity can finish tip body and then admit later origin.
    const drain = setInterval(() => {
      a.bufferedAmount = Math.max(0, a.bufferedAmount - 8 * 1024);
    }, 10);
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      assert.deepEqual(new Uint8Array(await tipReq), tipBody);
      assert.equal(laterOriginCalls, 1, 'later miss starts origin only after outbound drains');
      assert.deepEqual(new Uint8Array(await laterReq), laterBody);
      assert.equal(tipOriginCalls, 0, 'tip stayed a single cache serve');
    } finally {
      clearInterval(drain);
    }
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});

test('isMovieOutboundCongested mirrors low-water predicate for a peer or any open channel', () => {
  const transport = new PeerSegmentTransport({ lowWaterMark: 16 * 1024 });
  const [a, b] = connectedChannels();
  const second = new FakeChannel();
  assert.equal(transport.isMovieOutboundCongested(), false);
  assert.equal(transport.isMovieOutboundCongested('viewer'), false);
  attach(transport, 'viewer', a);
  attach(transport, 'other', second);
  a.bufferedAmount = 16 * 1024;
  assert.equal(transport.isMovieOutboundCongested('viewer'), false, 'at low water is not congested');
  assert.equal(transport.isMovieOutboundCongested(), false);
  a.bufferedAmount = 16 * 1024 + 1;
  assert.equal(transport.isMovieOutboundCongested('viewer'), true, 'above low water matches waitForOutboundBudget');
  assert.equal(transport.isMovieOutboundCongested('other'), false, 'named peer stays specific');
  assert.equal(transport.isMovieOutboundCongested(), true, 'any-open scan sees congested peer');
  a.bufferedAmount = 0;
  second.bufferedAmount = 32 * 1024;
  assert.equal(transport.isMovieOutboundCongested('viewer'), false);
  assert.equal(transport.isMovieOutboundCongested(), true);
  a.close();
  second.close();
  b.close();
  transport.close();
});

test('cache-only peer serve does not wait on outbound high water before provider', async () => {
  const { vi } = await import('vitest');
  vi.useFakeTimers();
  const seed = new PeerSegmentTransport({ highWaterMark: 48 * 1024 });
  const receiver = new PeerSegmentTransport({ requestTimeoutMs: 30_000 });
  const [a, b] = connectedChannels();
  const payload = new Uint8Array([1, 2]);
  let providerCalls = 0;
  seed.setProvider(() => {
    providerCalls += 1;
    return payload.buffer.slice(0);
  });
  attach(seed, 'receiver', a);
  attach(receiver, 'seed', b);
  try {
    await vi.advanceTimersByTimeAsync(0);
    a.bufferedAmount = 64 * 1024;
    const result = receiver.request('seed', 'cached-only', { timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(providerCalls, 1, 'cache-only provider runs immediately under congestion');
    // Drain so sendWithCapacity can finish the body.
    a.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(50);
    assert.deepEqual(new Uint8Array(await result), payload);
  } finally {
    seed.close();
    receiver.close();
    vi.useRealTimers();
  }
});
