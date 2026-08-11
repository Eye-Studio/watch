import { p2pLog } from '../media/p2pDebug';

const CHANNEL_LABEL = 'watch-segments-v1';
const PROTOCOL_VERSION = 1;
const REQUEST_ID_BYTES = 32;

type SegmentProvider = (key: string) => Promise<ArrayBuffer | null> | ArrayBuffer | null;

type ControlMessage =
  | { v: 1; type: 'hello' }
  | { v: 1; type: 'request'; requestId: string; key: string }
  | { v: 1; type: 'response'; requestId: string; byteLength: number }
  | { v: 1; type: 'complete'; requestId: string }
  | { v: 1; type: 'error'; requestId: string; message: string };

type PendingRequest = {
  peerId: string;
  chunks: Uint8Array[];
  byteLength: number | null;
  received: number;
  resolve: (value: ArrayBuffer) => void;
  reject: (reason: Error) => void;
  timer: number;
};

export type PeerSegmentRequestOptions = {
  timeoutMs?: number;
};

export type PeerSegmentTransportOptions = {
  chunkSize?: number;
  highWaterMark?: number;
  lowWaterMark?: number;
  requestTimeoutMs?: number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const createSegmentRequestId = () => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const encodeSegmentChunk = (requestId: string, chunk: Uint8Array) => {
  if (requestId.length !== REQUEST_ID_BYTES) throw new Error('Invalid segment request id');
  const framed = new Uint8Array(REQUEST_ID_BYTES + chunk.byteLength);
  framed.set(encoder.encode(requestId), 0);
  framed.set(chunk, REQUEST_ID_BYTES);
  return framed.buffer;
};

export const decodeSegmentChunk = (data: ArrayBuffer) => {
  const framed = new Uint8Array(data);
  if (framed.byteLength < REQUEST_ID_BYTES) throw new Error('Invalid segment chunk');
  return {
    requestId: decoder.decode(framed.subarray(0, REQUEST_ID_BYTES)),
    chunk: framed.slice(REQUEST_ID_BYTES),
  };
};

export const rotatePeerCandidates = (peerIds: string[], cursor: number) => {
  if (peerIds.length <= 1) return [...peerIds];
  const start = Math.abs(cursor) % peerIds.length;
  return [...peerIds.slice(start), ...peerIds.slice(0, start)];
};

const parseControlMessage = (raw: string): ControlMessage | null => {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.v !== PROTOCOL_VERSION || typeof parsed.type !== 'string') return null;
    if (parsed.type !== 'hello' && typeof parsed.requestId !== 'string') return null;
    return parsed as ControlMessage;
  } catch {
    return null;
  }
};

const concatenate = (chunks: Uint8Array[], byteLength: number) => {
  const result = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result.buffer;
};

export class PeerSegmentTransport {
  private readonly channels = new Map<string, RTCDataChannel>();
  private readonly compatiblePeers = new Set<string>();
  private readonly pending = new Map<string, PendingRequest>();
  private provider: SegmentProvider | null = null;
  private readonly chunkSize: number;
  private readonly highWaterMark: number;
  private readonly lowWaterMark: number;
  private readonly requestTimeoutMs: number;

  constructor(options: PeerSegmentTransportOptions = {}) {
    this.chunkSize = options.chunkSize ?? 16 * 1024;
    this.highWaterMark = options.highWaterMark ?? 512 * 1024;
    this.lowWaterMark = options.lowWaterMark ?? 128 * 1024;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 4_000;
  }

  setProvider(provider: SegmentProvider | null) {
    this.provider = provider;
  }

  attachPeer(peerId: string, pc: RTCPeerConnection, createChannel: boolean) {
    pc.ondatachannel = (event) => {
      if (event.channel.label === CHANNEL_LABEL) this.attachChannel(peerId, event.channel);
    };
    if (createChannel) this.attachChannel(peerId, pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
  }

  detachPeer(peerId: string) {
    this.compatiblePeers.delete(peerId);
    const channel = this.channels.get(peerId);
    if (channel) {
      this.channels.delete(peerId);
      channel.onmessage = null;
      channel.onclose = null;
      channel.onerror = null;
      if (channel.readyState !== 'closed') channel.close();
    }
    for (const [requestId, pending] of this.pending) {
      if (pending.peerId === peerId) this.rejectPending(requestId, new Error('Peer disconnected'));
    }
  }

  availablePeers() {
    return Array.from(this.channels.entries())
      .filter(([peerId, channel]) => channel.readyState === 'open' && this.compatiblePeers.has(peerId))
      .map(([peerId]) => peerId);
  }

  async request(peerId: string, key: string, options: PeerSegmentRequestOptions = {}) {
    const channel = this.channels.get(peerId);
    if (!channel || channel.readyState !== 'open') throw new Error('Peer segment channel is not open');
    const requestId = createSegmentRequestId();
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const timer = window.setTimeout(() => this.rejectPending(requestId, new Error('Peer segment request timed out')), timeoutMs);
      this.pending.set(requestId, { peerId, chunks: [], byteLength: null, received: 0, resolve, reject, timer });
      channel.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'request', requestId, key } satisfies ControlMessage));
    });
  }

  close() {
    for (const peerId of Array.from(this.channels.keys())) this.detachPeer(peerId);
    for (const requestId of Array.from(this.pending.keys())) this.rejectPending(requestId, new Error('Peer segment transport closed'));
    this.provider = null;
  }

  private attachChannel(peerId: string, channel: RTCDataChannel) {
    const previous = this.channels.get(peerId);
    if (previous && previous !== channel) {
      previous.onmessage = null;
      previous.onclose = null;
      previous.onerror = null;
      if (previous.readyState !== 'closed') previous.close();
    }
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = this.lowWaterMark;
    channel.onmessage = (event) => { void this.handleMessage(peerId, channel, event.data as unknown); };
    channel.onclose = () => {
      p2pLog('channel:closed', { peerId });
      if (this.channels.get(peerId) === channel) this.detachPeer(peerId);
    };
    channel.onerror = () => {
      if (this.channels.get(peerId) === channel) this.detachPeer(peerId);
    };
    const announceProtocol = () => {
      if (channel.readyState === 'open') channel.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'hello' } satisfies ControlMessage));
    };
    channel.onopen = () => {
      p2pLog('channel:open', { peerId });
      announceProtocol();
    };
    this.channels.set(peerId, channel);
    announceProtocol();
  }

  private async handleMessage(peerId: string, channel: RTCDataChannel, data: unknown) {
    if (typeof data === 'string') {
      const message = parseControlMessage(data);
      if (!message) return;
      if (message.type === 'hello') {
        this.compatiblePeers.add(peerId);
        p2pLog('channel:compatible', { peerId, availablePeers: this.availablePeers() });
        return;
      }
      if (message.type === 'request') {
        await this.serveRequest(channel, message);
        return;
      }
      const pending = this.pending.get(message.requestId);
      if (!pending || pending.peerId !== peerId) return;
      if (message.type === 'response') {
        if (!Number.isSafeInteger(message.byteLength) || message.byteLength < 0) {
          this.rejectPending(message.requestId, new Error('Peer returned an invalid segment size'));
          return;
        }
        pending.byteLength = message.byteLength;
      } else if (message.type === 'complete') {
        if (pending.byteLength == null || pending.received !== pending.byteLength) {
          this.rejectPending(message.requestId, new Error('Peer returned an incomplete segment'));
          return;
        }
        window.clearTimeout(pending.timer);
        this.pending.delete(message.requestId);
        pending.resolve(concatenate(pending.chunks, pending.received));
      } else if (message.type === 'error') {
        this.rejectPending(message.requestId, new Error(message.message || 'Peer could not provide segment'));
      }
      return;
    }
    const buffer = data instanceof ArrayBuffer
      ? data
      : ArrayBuffer.isView(data)
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : null;
    if (!(buffer instanceof ArrayBuffer)) return;
    const { requestId, chunk } = decodeSegmentChunk(buffer);
    const pending = this.pending.get(requestId);
    if (!pending || pending.peerId !== peerId || pending.byteLength == null) return;
    if (pending.received + chunk.byteLength > pending.byteLength) {
      this.rejectPending(requestId, new Error('Peer returned too much segment data'));
      return;
    }
    pending.chunks.push(chunk);
    pending.received += chunk.byteLength;
  }

  private async serveRequest(channel: RTCDataChannel, message: Extract<ControlMessage, { type: 'request' }>) {
    try {
      const data = await this.provider?.(message.key);
      if (!data) throw new Error('Segment is not cached');
      p2pLog('segment:serve', { key: message.key, bytes: data.byteLength });
      if (channel.readyState !== 'open') return;
      channel.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'response', requestId: message.requestId, byteLength: data.byteLength } satisfies ControlMessage));
      const bytes = new Uint8Array(data);
      for (let offset = 0; offset < bytes.byteLength; offset += this.chunkSize) {
        await this.waitForCapacity(channel);
        if (channel.readyState !== 'open') return;
        channel.send(encodeSegmentChunk(message.requestId, bytes.subarray(offset, Math.min(offset + this.chunkSize, bytes.byteLength))));
      }
      if (channel.readyState === 'open') channel.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'complete', requestId: message.requestId } satisfies ControlMessage));
    } catch (error) {
      p2pLog('segment:serve-failed', { key: message.key, reason: error instanceof Error ? error.message : 'Segment provider failed' });
      if (channel.readyState === 'open') {
        channel.send(JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'error',
          requestId: message.requestId,
          message: error instanceof Error ? error.message : 'Segment provider failed',
        } satisfies ControlMessage));
      }
    }
  }

  private waitForCapacity(channel: RTCDataChannel) {
    if (channel.bufferedAmount <= this.highWaterMark) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const onLow = () => { cleanup(); resolve(); };
      const onClose = () => { cleanup(); reject(new Error('Peer segment channel closed')); };
      const onTimeout = () => { cleanup(); reject(new Error('Peer segment channel remained congested')); };
      const timeout = window.setTimeout(onTimeout, this.requestTimeoutMs);
      const cleanup = () => {
        window.clearTimeout(timeout);
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
        channel.removeEventListener('error', onClose);
      };
      channel.addEventListener('bufferedamountlow', onLow, { once: true });
      channel.addEventListener('close', onClose, { once: true });
      channel.addEventListener('error', onClose, { once: true });
    });
  }

  private rejectPending(requestId: string, error: Error) {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.reject(error);
  }
}
