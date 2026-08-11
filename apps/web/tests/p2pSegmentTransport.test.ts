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

const attach = (transport: PeerSegmentTransport, peerId: string, channel: FakeChannel) => {
  const pc = {
    ondatachannel: null as ((event: { channel: RTCDataChannel }) => void) | null,
  };
  transport.attachPeer(peerId, pc as unknown as RTCPeerConnection, false);
  pc.ondatachannel?.({ channel: channel as unknown as RTCDataChannel });
};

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
