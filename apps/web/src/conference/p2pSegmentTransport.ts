import { p2pLog } from '../media/p2pDebug';

const CHANNEL_LABEL = 'watch-segments-v1';
const PROTOCOL_VERSION = 1;
const REQUEST_ID_BYTES = 32;
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;

export type SegmentProviderOptions = { allowOrigin: boolean; signal: AbortSignal; onPending: () => void };
type SegmentProvider = (key: string, options: SegmentProviderOptions, peerSocketId: string) => Promise<ArrayBuffer | null> | ArrayBuffer | null;

type ControlMessage =
  | { v: 1; type: 'hello'; demandFill?: boolean; cooperativeLoad?: boolean }
  | { v: 1; type: 'request'; requestId: string; key: string; allowOrigin?: boolean }
  | { v: 1; type: 'cancel'; requestId: string }
  | { v: 1; type: 'pending'; requestId: string }
  | { v: 1; type: 'response'; requestId: string; byteLength: number }
  | { v: 1; type: 'complete'; requestId: string }
  | { v: 1; type: 'error'; requestId: string; message: string };

type PendingRequest = {
  peerId: string;
  countMediaPayload: boolean;
  chunks: Uint8Array[];
  byteLength: number | null;
  received: number;
  resolve: (value: ArrayBuffer) => void;
  reject: (reason: Error) => void;
  timer: number;
  startedAt: number;
  stallMs: number;
  demandPending: boolean;
  allowOrigin: boolean;
  demandDeadline: number;
  onPending?: () => void;
  cleanupAbort?: () => void;
};

export type PeerSegmentRequestOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  allowOrigin?: boolean;
  demandTimeoutMs?: number;
  onPending?: () => void;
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
    if (parsed.type === 'hello') return { v: 1, type: 'hello', demandFill: parsed.demandFill === true, cooperativeLoad: parsed.cooperativeLoad === true };
    if (typeof parsed.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(parsed.requestId)) return null;
    if (!['request', 'cancel', 'pending', 'response', 'complete', 'error'].includes(parsed.type)) return null;
    if (parsed.type === 'request' && (typeof parsed.key !== 'string' || parsed.key.length > 8192)) return null;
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
  private readonly channelPeers = new WeakMap<RTCDataChannel, RTCPeerConnection>();
  private readonly channels = new Map<string, RTCDataChannel>();
  private readonly compatiblePeers = new Set<string>();
  private readonly demandPeers = new Set<string>();
  private readonly cooperativePeers = new Set<string>();
  private readonly serveControllers = new Map<AbortController, { channel: RTCDataChannel; requestId: string }>();
  private readonly pending = new Map<string, PendingRequest>();
  private receivedMovieBytes = new Map<string, number>();
  private sentMovieBytes = new Map<string, number>();
  private activeServes = 0;
  private outgoingBytes = 0;
  private provider: SegmentProvider | null = null;
  private readonly chunkSize: number;
  private readonly highWaterMark: number;
  private readonly lowWaterMark: number;
  private readonly requestTimeoutMs: number;

  constructor(options: PeerSegmentTransportOptions = {}) {
    this.chunkSize = options.chunkSize ?? 16 * 1024;
    this.highWaterMark = options.highWaterMark ?? 512 * 1024;
    this.lowWaterMark = options.lowWaterMark ?? 128 * 1024;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 2_500;
  }

  takeReceivedMovieBytes(): Map<string, number> {
    const bytes = this.receivedMovieBytes;
    this.receivedMovieBytes = new Map();
    return bytes;
  }

  takeSentMovieBytes(): Map<string, number> {
    const bytes = this.sentMovieBytes;
    this.sentMovieBytes = new Map();
    return bytes;
  }

  setProvider(provider: SegmentProvider | null) {
    for (const controller of this.serveControllers.keys()) controller.abort();
    this.provider = provider;
  }

  attachPeer(peerId: string, pc: RTCPeerConnection, createChannel: boolean) {
    p2pLog('channel:attach-peer', { peerId, createChannel });
    const registerChannel = (channel: RTCDataChannel) => {
      this.channelPeers.set(channel, pc);
      this.attachChannel(peerId, channel);
    };
    pc.ondatachannel = (event) => {
      if (event.channel.label === CHANNEL_LABEL) registerChannel(event.channel);
    };
    if (createChannel) registerChannel(pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
  }

  detachPeer(peerId: string) {
    this.compatiblePeers.delete(peerId);
    this.demandPeers.delete(peerId);
    this.cooperativePeers.delete(peerId);
    const channel = this.channels.get(peerId);
    if (channel) {
      for (const [controller, serve] of this.serveControllers) if (serve.channel === channel) controller.abort();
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

  private isDirect(channel: RTCDataChannel): boolean {
    const pair = this.channelPeers.get(channel)?.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
    const isDirectCandidate = (type: RTCIceCandidateType | null | undefined) =>
      type === 'host' || type === 'srflx' || type === 'prflx';
    return isDirectCandidate(pair?.local.type) && isDirectCandidate(pair?.remote.type);
  }

  availablePeers() {
    return Array.from(this.channels.entries())
      .filter(([peerId, channel]) => channel.readyState === 'open' && this.isDirect(channel) && this.compatiblePeers.has(peerId))
      .map(([peerId]) => peerId);
  }

  availableCooperativePeers() { return this.availablePeers().filter(id => this.cooperativePeers.has(id)); }

  availableDemandPeers() { return this.availablePeers().filter(id => this.demandPeers.has(id)); }

  requestCooperativeOrigin(peerId: string, key: string, signal: AbortSignal) {
    // The response header shares the ordered lane with up to 512 KiB of
    // queued movie data. At 2 Mbit/s those bytes alone need about two seconds.
    return this.request(peerId, key, { signal, timeoutMs: 3_500, allowOrigin: true, demandTimeoutMs: 6_000 });
  }

  /** Cache sweep first, then one origin-capable provider at a time. */
  async requestFromPeers(key: string, options: { signal: AbortSignal; cursor?: number; discoveryDeadline?: number; onPending?: () => void; cacheOnly?: boolean }) {
    const { signal, onPending } = options, cursor = options.cursor ?? 0;
    const discoveryDeadline = options.discoveryDeadline ?? performance.now() + 6_000;
    const available = this.availablePeers(), candidates = rotatePeerCandidates(available, cursor).slice(0, 3);
    p2pLog('segment:candidates', { key, available, candidates, cursor });
    let lastError: unknown;
    const remaining = discoveryDeadline - performance.now();
    if (candidates.length > 0 && remaining > 0 && !signal.aborted) {
      const cacheRace = new AbortController();
      const abortRace = () => cacheRace.abort();
      signal.addEventListener('abort', abortRace, { once: true });
      try {
        const winner = await Promise.any(candidates.map(async peerId => ({
          peerId,
          data: await this.request(peerId, key, {
            timeoutMs: Math.min(2_500, remaining),
            signal: cacheRace.signal,
          }),
        })));
        p2pLog('segment:received', { peerId: winner.peerId, key, bytes: winner.data.byteLength });
        return winner.data;
      } catch (error) {
        lastError = error instanceof AggregateError ? error.errors[0] : error;
      } finally {
        signal.removeEventListener('abort', abortRace);
        abortRace();
      }
    }
    const demandDeadline = performance.now() + 30_000;
    for (const peerId of options.cacheOnly ? [] : rotatePeerCandidates(this.availableDemandPeers(), cursor).slice(0, 3)) {
      if (signal.aborted) throw new DOMException('Segment request aborted', 'AbortError');
      const remaining = demandDeadline - performance.now(); if (remaining <= 0) break;
      try { return await this.request(peerId, key, { timeoutMs: Math.min(2_500, remaining), signal, allowOrigin: true, onPending, demandTimeoutMs: remaining }); }
      catch (error) { lastError = error; }
    }
    throw lastError instanceof Error ? lastError : new Error('HLS segment is unavailable from web peers');
  }

  async request(peerId: string, key: string, options: PeerSegmentRequestOptions = {}) {
    if (options.signal?.aborted) throw new Error('Peer segment request aborted');
    if (this.pending.size >= 32) throw new Error('Too many pending segment requests');
    const channel = this.channels.get(peerId);
    if (!channel || channel.readyState !== 'open' || !this.isDirect(channel)) throw new Error('Peer segment has no direct ICE path');
    const requestId = createSegmentRequestId();
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const timer = window.setTimeout(() => this.rejectPending(requestId, new Error('Peer segment request timed out')), timeoutMs);
      const onAbort = () => this.rejectPending(requestId, new Error('Peer segment request aborted'));
      this.pending.set(requestId, { peerId, chunks: [], byteLength: null, received: 0, resolve, reject, timer, startedAt: performance.now(), stallMs: this.requestTimeoutMs, demandPending: false, allowOrigin: options.allowOrigin === true && this.demandPeers.has(peerId), demandDeadline: performance.now() + Math.max(1, Math.min(30_000, options.demandTimeoutMs ?? 30_000)), onPending: options.allowOrigin ? options.onPending : undefined,
        countMediaPayload: !key.endsWith('|mp4meta-v1') && !key.endsWith('|hls-playlist-v1'),
        cleanupAbort: () => options.signal?.removeEventListener('abort', onAbort) });
      options.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        channel.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'request', requestId, key, ...(options.allowOrigin ? { allowOrigin: true } : {}) } satisfies ControlMessage));
      } catch {
        this.rejectPending(requestId, new Error('Peer segment send failed'));
      }
    });
  }

  close() {
    for (const peerId of Array.from(this.channels.keys())) this.detachPeer(peerId);
    for (const requestId of Array.from(this.pending.keys())) this.rejectPending(requestId, new Error('Peer segment transport closed'));
    this.provider = null;
  }

  private attachChannel(peerId: string, channel: RTCDataChannel) {
    p2pLog('channel:attach', { peerId, state: channel.readyState });
    const previous = this.channels.get(peerId);
    if (previous && previous !== channel) {
      this.compatiblePeers.delete(peerId);
      this.demandPeers.delete(peerId);
      this.cooperativePeers.delete(peerId);
      for (const [id, pending] of this.pending) {
        if (pending.peerId === peerId) this.rejectPending(id, new Error('Peer channel replaced'));
      }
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
      if (channel.readyState === 'open') channel.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'hello', demandFill: true, cooperativeLoad: true } satisfies ControlMessage));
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
        if (message.demandFill) this.demandPeers.add(peerId); else this.demandPeers.delete(peerId);
        if (message.cooperativeLoad && message.demandFill) this.cooperativePeers.add(peerId); else this.cooperativePeers.delete(peerId);
        p2pLog('channel:compatible', { peerId, availablePeers: this.availablePeers() });
        return;
      }
      if (!this.isDirect(channel)) return;
      if (message.type === 'cancel') {
        for (const [controller, serve] of this.serveControllers) if (serve.channel === channel && serve.requestId === message.requestId) controller.abort();
        return;
      }
      if (message.type === 'request') {
        await this.serveRequest(peerId, channel, message);
        return;
      }
      const pending = this.pending.get(message.requestId);
      if (!pending || pending.peerId !== peerId) return;
      if (message.type === 'pending') {
        if (pending.allowOrigin && !pending.demandPending && pending.byteLength === null) {
          pending.demandPending = true;
          pending.onPending?.();
          window.clearTimeout(pending.timer);
          pending.timer = window.setTimeout(() => this.rejectPending(message.requestId, new Error('Peer origin acquisition timed out')), Math.max(0, pending.demandDeadline - performance.now()));
        }
      } else if (message.type === 'response') {
        const reservedBytes = Array.from(this.pending.values()).reduce((total, item) => total + (item.byteLength ?? 0), 0);
        if (pending.byteLength !== null || !Number.isSafeInteger(message.byteLength) || message.byteLength < 0 || message.byteLength > MAX_SEGMENT_BYTES || reservedBytes + message.byteLength > 64 * 1024 * 1024) {
          this.rejectPending(message.requestId, new Error('Peer returned an invalid segment size'));
          return;
        }
        pending.byteLength = message.byteLength;
        pending.startedAt = performance.now();
        this.refreshProgress(message.requestId, pending);
      } else if (message.type === 'complete') {
        if (pending.byteLength == null || pending.received !== pending.byteLength) {
          this.rejectPending(message.requestId, new Error('Peer returned an incomplete segment'));
          return;
        }
        window.clearTimeout(pending.timer);
        pending.cleanupAbort?.();
        this.pending.delete(message.requestId);
        pending.resolve(concatenate(pending.chunks, pending.received));
      } else if (message.type === 'error') {
        this.rejectPending(message.requestId, new Error(message.message || 'Peer could not provide segment'));
      }
      return;
    }
    if (!this.isDirect(channel)) return;
    const buffer = data instanceof ArrayBuffer
      ? data
      : ArrayBuffer.isView(data)
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : null;
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < REQUEST_ID_BYTES) return;
    const { requestId, chunk } = decodeSegmentChunk(buffer);
    const pending = this.pending.get(requestId);
    if (!pending || pending.peerId !== peerId || pending.byteLength == null) return;
    if (pending.received + chunk.byteLength > pending.byteLength) {
      this.rejectPending(requestId, new Error('Peer returned too much segment data'));
      return;
    }
    pending.chunks.push(chunk);
    pending.received += chunk.byteLength;
    if (chunk.byteLength > 0) {
      if (pending.countMediaPayload) {
        this.receivedMovieBytes.set(peerId, (this.receivedMovieBytes.get(peerId) ?? 0) + chunk.byteLength);
      }
      this.refreshProgress(requestId, pending);
    }
  }

  private safeError(channel: RTCDataChannel, requestId: string, message: string) {
    try { if (channel.readyState === 'open') channel.send(JSON.stringify({ v: 1, type: 'error', requestId, message })); } catch { /* Best effort: peer stall timer remains bounded. */ }
  }

  private async serveRequest(peerId: string, channel: RTCDataChannel, message: Extract<ControlMessage, { type: 'request' }>) {
    if (this.activeServes >= 4) { this.safeError(channel, message.requestId, 'Peer is busy'); return; }
    this.activeServes += 1;
    let reserved = 0;
    const controller = new AbortController();
    this.serveControllers.set(controller, { channel, requestId: message.requestId });
    const acquisitionTimer = window.setTimeout(() => controller.abort(), 30_000);
    try {
      let announced = false;
      const data = await this.provider?.(message.key, {
        allowOrigin: message.allowOrigin === true, signal: controller.signal,
        onPending: () => {
          if (!announced && message.allowOrigin === true && !controller.signal.aborted) {
            announced = true;
            try { channel.send(JSON.stringify({ v: 1, type: 'pending', requestId: message.requestId })); } catch { controller.abort(); }
          }
        },
      }, peerId);
      if (controller.signal.aborted) throw new Error('Peer acquisition cancelled');
      window.clearTimeout(acquisitionTimer);
      const transferDeadline = performance.now() + 30_000;
      if (!data) throw new Error('Segment is not cached');
      if (data.byteLength > MAX_SEGMENT_BYTES || this.outgoingBytes + data.byteLength > 64 * 1024 * 1024) throw new Error('Segment exceeds peer transfer limit');
      reserved = data.byteLength; this.outgoingBytes += reserved;
      p2pLog('segment:serve', { key: message.key, bytes: data.byteLength });
      if (channel.readyState !== 'open') return;
      await this.sendWithCapacity(channel, JSON.stringify({ v: PROTOCOL_VERSION, type: 'response', requestId: message.requestId, byteLength: data.byteLength } satisfies ControlMessage), transferDeadline, controller.signal);
      const bytes = new Uint8Array(data);
      for (let offset = 0; offset < bytes.byteLength; offset += this.chunkSize) {
        if (controller.signal.aborted) throw new Error('Peer serve cancelled');
        if (performance.now() >= transferDeadline) throw new Error('Peer segment transfer exceeded its limit');
        const chunk = bytes.subarray(offset, Math.min(offset + this.chunkSize, bytes.byteLength));
        await this.sendWithCapacity(channel, encodeSegmentChunk(message.requestId, chunk), transferDeadline, controller.signal);
        if (!message.key.endsWith('|mp4meta-v1') && !message.key.endsWith('|hls-playlist-v1')) {
          this.sentMovieBytes.set(peerId, (this.sentMovieBytes.get(peerId) ?? 0) + chunk.byteLength);
        }
      }
      if (channel.readyState === 'open') await this.sendWithCapacity(channel, JSON.stringify({ v: PROTOCOL_VERSION, type: 'complete', requestId: message.requestId } satisfies ControlMessage), transferDeadline, controller.signal);
    } catch (error) {
      this.safeError(channel, message.requestId, error instanceof Error ? error.message : 'Segment provider failed');
    } finally {
      window.clearTimeout(acquisitionTimer);
      this.serveControllers.delete(controller);
      controller.abort();
      this.outgoingBytes -= reserved;
      this.activeServes -= 1;
    }
  }

  private refreshProgress(requestId: string, pending: PendingRequest) {
    window.clearTimeout(pending.timer);
    const remaining = Math.min(pending.stallMs, 30_000 - (performance.now() - pending.startedAt));
    pending.timer = window.setTimeout(() => this.rejectPending(requestId, new Error('Peer segment request timed out')), Math.max(0, remaining));
  }

  private async sendWithCapacity(channel: RTCDataChannel, frame: string | ArrayBuffer, transferDeadline = performance.now() + 30_000, signal?: AbortSignal) {
    let stallDeadline = Math.min(transferDeadline, performance.now() + 2_500);
    let previousBuffered = channel.bufferedAmount;
    for (;;) {
      if (signal?.aborted || channel.readyState !== 'open' || !this.isDirect(channel)) throw new Error('Peer segment has no direct ICE path');
      const buffered = channel.bufferedAmount;
      if (buffered < previousBuffered) stallDeadline = Math.min(transferDeadline, performance.now() + 2_500);
      previousBuffered = buffered;
      if (performance.now() >= stallDeadline) throw new Error('Peer segment channel remained congested');
      if (channel.bufferedAmount <= this.highWaterMark) {
        try { if (typeof frame === 'string') channel.send(frame); else channel.send(frame); return; }
        catch (error) {
          if (!(error instanceof Error) || error.name !== 'OperationError' || channel.readyState !== 'open') throw error;
        }
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 10));
    }
  }

  private rejectPending(requestId: string, error: Error) {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pending.cleanupAbort?.();
    this.pending.delete(requestId);
    try { this.channels.get(pending.peerId)?.send(JSON.stringify({ v: 1, type: 'cancel', requestId })); } catch { /* Closed peer. */ }
    pending.reject(error);
  }
}
