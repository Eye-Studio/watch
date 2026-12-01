import { p2pLog } from '../media/p2pDebug';
import { isPreparedReadyEpoch } from '../media/preparedOrdinalOwnership';
/** Trusted media ordinal from a segment key path fragment (never logs the key). */
function ordinalFromSegmentKey(key: string): number | undefined {
  const match = /(?:chunk|seg)[_-]([0-9]+)[.]m4s/.exec(key);
  if (!match) return undefined;
  const ordinal = Number(match[1]);
  return Number.isSafeInteger(ordinal) && ordinal >= 0 ? ordinal : undefined;
}

const CHANNEL_LABEL = 'watch-segments-v1';
const PROTOCOL_VERSION = 1;
const REQUEST_ID_BYTES = 32;
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;

export type SegmentProviderOptions = {
  allowOrigin: boolean;
  signal: AbortSignal;
  /** Optional exact-key admitted HTTP active+queued count (0..32) for prepared-owner timeout arming. */
  onPending: (ownerFillQueueDepth?: number) => void;
  /**
   * Exact monotonic deadline (`performance.now`) required to enter the prepared-owner
   * exact-key waitlist when two origin jobs are already active. Missing deadline rejects
   * overload rather than inventing one. Local-only; not on the wire.
   */
  ownerDemandDeadlineAt?: number;
  /** Prefer this waiter on equal deadlines (local decoder before peer). */
  ownerDemandLocal?: boolean;
};
type SegmentProvider = (key: string, options: SegmentProviderOptions, peerSocketId: string) => Promise<ArrayBuffer | null> | ArrayBuffer | null;

type ControlMessage =
  | {
    v: 1;
    type: 'hello';
    demandFill?: boolean;
    cooperativeLoad?: boolean;
    /** Opt-in prepared HLS ordinal-split capability (ignored by legacy peers). */
    preparedSplit?: boolean;
    /** Opaque same-package ready epoch; omit/clear when not recipe-ready. */
    preparedReadyEpoch?: string;
  }
  | {
    v: 1;
    type: 'request';
    requestId: string;
    key: string;
    allowOrigin?: boolean;
    /** Relative remaining request expiry (ms); Android field name exact. */
    ownerWaitBudgetMs?: number;
  }
  | { v: 1; type: 'cancel'; requestId: string }
  | { v: 1; type: 'pending'; requestId: string; ownerFillQueueDepth?: number }
  | { v: 1; type: 'response'; requestId: string; byteLength: number }
  | { v: 1; type: 'complete'; requestId: string }
  | { v: 1; type: 'error'; requestId: string; message: string };

/** Wire/hint validation for optional pending.ownerFillQueueDepth (integer 0..32). */
export function parseOwnerFillQueueDepth(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 32
    ? value
    : undefined;
}

/** Wire validation for optional request.ownerWaitBudgetMs (integer 1..6000). */
export function parseOwnerWaitBudgetMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6_000
    ? value
    : undefined;
}

/**
 * Encode remaining local request expiry as a relative wire budget.
 * No wall-clock across peers — callers pass remaining ms from an existing deadline.
 */
export function encodeOwnerWaitBudgetMs(remainingMs: number): number | undefined {
  if (!Number.isFinite(remainingMs)) return undefined;
  const whole = Math.trunc(remainingMs);
  if (whole < 1) return undefined;
  return Math.min(6_000, whole);
}

/** Disposable debug outcomes for exact prepared-owner admitted-fill (no IDs/keys). */
export type PreparedOwnerAdmittedFillOutcome =
  | 'armed'
  | 'complete'
  | 'timeout'
  | 'aborted'
  | 'owner_changed'
  | 'error';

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
  preparedOwnerEpoch?: string;
  /** Optional trusted HLS/MP4 ordinal when the caller already knows it (telemetry only). */
  ordinal?: number;
  /** Monotonic stamp when the first pending armed the 30s admitted-fill budget. */
  admittedAt?: number;
  /** Provider hint from first valid pending.ownerFillQueueDepth (telemetry). */
  ownerFillQueueDepth?: number;
  queuedOnSend?: number;
  /** Sole prepared-owner header grace already consumed (at most one 8s ceiling). */
  soleOwnerHeaderExtended?: boolean;
};

export type PeerSegmentRequestOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  allowOrigin?: boolean;
  demandTimeoutMs?: number;
  preparedOwnerEpoch?: string;
  /** Telemetry-only; never used for scheduling or ownership. */
  ordinal?: number;
  onPending?: () => void;
};

export type PeerSegmentTransportOptions = {
  chunkSize?: number;
  highWaterMark?: number;
  lowWaterMark?: number;
  requestTimeoutMs?: number;
};

/** Prepared outbound frame class for JS waiter admit (not on the wire). */
type OutboundFrameKind = 'response' | 'body' | 'complete';

/** In-memory per-channel outbound frame waiting for SCTP admit (no wire fields). */
type OutboundFrameWaiter = {
  ordinal: number | undefined;
  sequence: number;
  kind: OutboundFrameKind;
  frame: string | ArrayBuffer;
  transferDeadline: number;
  signal?: AbortSignal;
  previousBuffered: number;
  stallDeadline: number;
  resolve: () => void;
  reject: (error: Error) => void;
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
    if (parsed.type === 'hello') {
      const preparedSplit = parsed.preparedSplit === true;
      const readyRaw = parsed.preparedReadyEpoch;
      const preparedReadyEpoch = typeof readyRaw === 'string' && isPreparedReadyEpoch(readyRaw)
        ? readyRaw
        : undefined;
      return {
        v: 1,
        type: 'hello',
        demandFill: parsed.demandFill === true,
        cooperativeLoad: parsed.cooperativeLoad === true,
        ...(preparedSplit ? { preparedSplit: true } : {}),
        ...(preparedSplit && preparedReadyEpoch ? { preparedReadyEpoch } : {}),
      };
    }
    if (typeof parsed.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(parsed.requestId)) return null;
    if (!['request', 'cancel', 'pending', 'response', 'complete', 'error'].includes(parsed.type)) return null;
    if (parsed.type === 'request') {
      if (typeof parsed.key !== 'string' || parsed.key.length > 8192) return null;
      const ownerWaitBudgetMs = parseOwnerWaitBudgetMs(parsed.ownerWaitBudgetMs);
      return {
        v: 1,
        type: 'request',
        requestId: parsed.requestId,
        key: parsed.key,
        ...(parsed.allowOrigin === true ? { allowOrigin: true } : {}),
        ...(ownerWaitBudgetMs != null ? { ownerWaitBudgetMs } : {}),
      };
    }
    if (parsed.type === 'pending') {
      // Keep finite numeric wire hints (incl. out-of-range) so sanitized
      // first-pending diagnostics can distinguish missing vs invalid; admission
      // still validates via parseOwnerFillQueueDepth at the decision site.
      const rawDepth = parsed.ownerFillQueueDepth;
      return {
        v: 1,
        type: 'pending',
        requestId: parsed.requestId,
        ...(typeof rawDepth === 'number' && Number.isFinite(rawDepth) ? { ownerFillQueueDepth: rawDepth } : {}),
      };
    }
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
  private readonly lastMovieBodyAt = new WeakMap<RTCDataChannel, number>();
  private readonly channelPeers = new WeakMap<RTCDataChannel, RTCPeerConnection>();
  private readonly channels = new Map<string, RTCDataChannel>();
  private readonly compatiblePeers = new Set<string>();
  private readonly demandPeers = new Set<string>();
  private readonly cooperativePeers = new Set<string>();
  private readonly preparedSplitPeers = new Set<string>();
  private readonly preparedReadyEpochByPeer = new Map<string, string>();
  private readonly preparedReadyObservers = new Set<() => void>();
  /** Peers whose watch-segments-v1 channel reached `open` this membership. */
  private readonly openedPeers = new Set<string>();
  /** Unexpected open→closed while still mapped (not cleanup/replace). */
  private readonly unexpectedCloseObservers = new Set<(peerId: string) => void>();
  private localPreparedSplit = false;
  private localPreparedReadyEpoch: string | null = null;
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
  /** Per-channel ready body frames awaiting admit; earlier validated ordinal wins. */
  private readonly outboundWaiters = new WeakMap<RTCDataChannel, OutboundFrameWaiter[]>();
  /** Active prepared body serves on a channel (requestId → ordinal) until complete/abort. */
  private readonly activePreparedServes = new WeakMap<RTCDataChannel, Map<string, number>>();
  private readonly outboundDraining = new WeakSet<RTCDataChannel>();
  private outboundSequence = 0;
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

  /**
   * Sanitized view for bounded segment-DC stall / closed recovery. Candidate
   * types only; never addresses. `directIce` mirrors serve-path `isDirect`.
   * Hello is reported only while the mapped channel is actually `open`.
   */
  segmentChannelRecoveryView(peerId: string): {
    readyState: RTCDataChannelState | null;
    helloCompatible: boolean;
    /** True after this peer's channel reached `open` (survives unexpected close). */
    hadOpened: boolean;
    localIceType: RTCIceCandidateType | null;
    remoteIceType: RTCIceCandidateType | null;
    directIce: boolean;
  } {
    const channel = this.channels.get(peerId) ?? null;
    const pair = channel
      ? this.channelPeers.get(channel)?.sctp?.transport.iceTransport.getSelectedCandidatePair?.()
      : undefined;
    const localIceType = pair?.local.type ?? null;
    const remoteIceType = pair?.remote.type ?? null;
    const isDirectCandidate = (type: RTCIceCandidateType | null | undefined) =>
      type === 'host' || type === 'srflx' || type === 'prflx';
    const directIce = isDirectCandidate(localIceType) && isDirectCandidate(remoteIceType);
    const readyState = channel?.readyState ?? null;
    return {
      readyState,
      // Stale hello on closed/missing DC must never look healthy.
      helloCompatible: readyState === 'open' && this.compatiblePeers.has(peerId),
      hadOpened: this.openedPeers.has(peerId),
      localIceType,
      remoteIceType,
      directIce,
    };
  }

  /**
   * Negotiation-owner reopen of `watch-segments-v1` on an already-connected PC.
   * Avoids tearing down camera/audio transceivers. Returns false when an open
   * channel already exists or createDataChannel is unavailable.
   */
  reopenOwnerChannel(peerId: string, pc: RTCPeerConnection): boolean {
    const existing = this.channels.get(peerId);
    if (existing?.readyState === 'open') return false;
    if (typeof pc.createDataChannel !== 'function') return false;
    // Drop closed/connecting mapping; keep hadOpened for recovery correlation.
    if (existing) this.detachPeer(peerId, { clearOpened: false });
    try {
      const channel = pc.createDataChannel(CHANNEL_LABEL, { ordered: true });
      this.channelPeers.set(channel, pc);
      this.attachChannel(peerId, channel);
      p2pLog('channel:reopen-owner', { peerId });
      return true;
    } catch {
      return false;
    }
  }

  observePreparedReadiness(observer: () => void): () => void {
    this.preparedReadyObservers.add(observer);
    return () => { this.preparedReadyObservers.delete(observer); };
  }

  /** Notify when a previously attached channel closes without intentional detach. */
  observeUnexpectedChannelClose(observer: (peerId: string) => void): () => void {
    this.unexpectedCloseObservers.add(observer);
    return () => { this.unexpectedCloseObservers.delete(observer); };
  }

  private notifyPreparedReadiness() {
    for (const observer of this.preparedReadyObservers) observer();
  }

  /**
   * Detach a peer channel. Intentional cleanup/leave clears `openedPeers`;
   * unexpected close keeps `hadOpened` so closed-channel recovery can arm.
   */
  detachPeer(peerId: string, options: { clearOpened?: boolean } = {}) {
    const clearOpened = options.clearOpened !== false;
    this.compatiblePeers.delete(peerId);
    this.demandPeers.delete(peerId);
    this.cooperativePeers.delete(peerId);
    this.preparedSplitPeers.delete(peerId);
    if (clearOpened) this.openedPeers.delete(peerId);
    if (this.preparedReadyEpochByPeer.delete(peerId)) this.notifyPreparedReadiness();
    const channel = this.channels.get(peerId);
    if (channel) {
      for (const [controller, serve] of this.serveControllers) if (serve.channel === channel) controller.abort();
      this.channels.delete(peerId);
      channel.onmessage = null;
      channel.onclose = null;
      channel.onerror = null;
      channel.onbufferedamountlow = null;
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

  /**
   * Read-only production signal mirroring {@link waitForOutboundBudget}:
   * `bufferedAmount > lowWaterMark` on an open movie DC. Prefer a single
   * negotiated-owner relevant `peerId`; omit it only to scan any open channel
   * (max-across). Closed/missing channels are not congested.
   */
  isMovieOutboundCongested(peerId?: string): boolean {
    const aboveLowWater = (channel: RTCDataChannel | undefined) => (
      Boolean(channel && channel.readyState === 'open' && channel.bufferedAmount > this.lowWaterMark)
    );
    if (peerId != null) return aboveLowWater(this.channels.get(peerId));
    for (const channel of this.channels.values()) {
      if (aboveLowWater(channel)) return true;
    }
    return false;
  }

  availableCooperativePeers() { return this.availablePeers().filter(id => this.cooperativePeers.has(id)); }

  availableDemandPeers() { return this.availablePeers().filter(id => this.demandPeers.has(id)); }

  /**
   * Direct peers that opted into preparedSplit and advertised the exact opaque
   * ready epoch. Legacy hellos never appear here.
   * Callers pass the local ready epoch; mismatch (e.g. fixed-seed-v2: vs bare/v1)
   * yields an empty set via exact string equality — do not query with a remote epoch.
   */
  availablePreparedSplitPeers(readyEpoch: string) {
    if (!isPreparedReadyEpoch(readyEpoch)) return [];
    return this.availablePeers().filter(
      (id) => this.preparedSplitPeers.has(id) && this.preparedReadyEpochByPeer.get(id) === readyEpoch,
    );
  }

  /**
   * Advertise/clear prepared ordinal-split capability and recipe readiness.
   * Re-announces hello on open channels; clears readiness on disable/rollover.
   */
  setPreparedSplitHello(options: { enabled: boolean; readyEpoch: string | null }) {
    const nextEnabled = options.enabled === true;
    const nextEpoch = nextEnabled
      && typeof options.readyEpoch === 'string'
      && isPreparedReadyEpoch(options.readyEpoch)
      ? options.readyEpoch
      : null;
    if (this.localPreparedSplit === nextEnabled && this.localPreparedReadyEpoch === nextEpoch) return;
    this.localPreparedSplit = nextEnabled;
    this.localPreparedReadyEpoch = nextEpoch;
    this.announceHelloToOpenChannels();
    this.notifyPreparedReadiness();
  }

  requestCooperativeOrigin(
    peerId: string,
    key: string,
    signal: AbortSignal,
    preparedOwnerEpoch?: string,
    ordinal?: number,
  ) {
    if (preparedOwnerEpoch && !this.isPreparedOwnerCurrent(peerId, preparedOwnerEpoch)) {
      return Promise.reject(new DOMException('Prepared movie owner changed', 'AbortError'));
    }
    return this.request(peerId, key, {
      // Short discovery/header wait; long 30s admitted budget arms only on first
      // valid pending.ownerFillQueueDepth <= 2 (legacy/invalid stay short).
      signal, timeoutMs: 3_500, allowOrigin: true,
      demandTimeoutMs: 6_000,
      preparedOwnerEpoch,
      ...(typeof ordinal === 'number' && Number.isFinite(ordinal) && ordinal >= 0 ? { ordinal } : {}),
    });
  }

  /** Best-effort debug only: outcome/elapsed/ordinal?/queueDepth/ownerFillQueueDepth? — never URLs, IDs, or keys. */
  private logPreparedOwnerAdmittedFill(
    pending: PendingRequest,
    outcome: PreparedOwnerAdmittedFillOutcome,
    ownerFillQueueDepth?: number,
  ) {
    if (!pending.preparedOwnerEpoch) return;
    const anchor = outcome === 'armed' ? pending.startedAt : (pending.admittedAt ?? pending.startedAt);
    const details: Record<string, unknown> = {
      outcome,
      elapsedMs: Math.max(0, Math.round(performance.now() - anchor)),
      queueDepth: this.pending.size,
    };
    if (typeof pending.ordinal === 'number' && Number.isFinite(pending.ordinal) && pending.ordinal >= 0) {
      details.ordinal = pending.ordinal;
    }
    const depth = ownerFillQueueDepth ?? pending.ownerFillQueueDepth;
    if (typeof depth === 'number') details.ownerFillQueueDepth = depth;
    p2pLog('prepared-owner:admitted-fill', details);
  }



  private classifyPreparedOwnerSettle(error: Error): PreparedOwnerAdmittedFillOutcome {
    if (error.name === 'AbortError' || /Prepared movie owner changed/i.test(error.message)) {
      return /owner changed/i.test(error.message) ? 'owner_changed' : 'aborted';
    }
    if (/origin acquisition timed out/i.test(error.message)) return 'timeout';
    if (/aborted|timed out/i.test(error.message)) return /timed out/i.test(error.message) ? 'timeout' : 'aborted';
    return 'error';
  }

  private isPreparedOwnerCurrent(peerId: string, epoch: string): boolean {
    return this.localPreparedReadyEpoch === epoch && this.availablePreparedSplitPeers(epoch).includes(peerId);
  }

  /**
   * True when this peer is the only direct compatible peer and the only
   * validated prepared-ready owner for `epoch` (fixed-seed sole-owner rooms).
   */
  private isSolePreparedOwnerPeer(peerId: string, epoch: string): boolean {
    if (!this.isPreparedOwnerCurrent(peerId, epoch)) return false;
    const peers = this.availablePeers();
    const ready = this.availablePreparedSplitPeers(epoch);
    return peers.length === 1 && ready.length === 1 && peers[0] === peerId && ready[0] === peerId;
  }

  private onRequestHeaderTimeout(requestId: string, channel: RTCDataChannel) {
    const pending = this.pending.get(requestId);
    const epoch = pending?.preparedOwnerEpoch;
    const now = performance.now();
    if (pending && epoch && this.isPreparedOwnerCurrent(pending.peerId, epoch)) {
      const receivedRecently = now - (this.lastMovieBodyAt.get(channel) ?? -Infinity) <= 3_000;
      const queuedOnSend = pending.queuedOnSend ?? 0;
      const queueMadeProgress = queuedOnSend >= 32 * 1024 && channel.bufferedAmount < queuedOnSend;
      // Viewer egress still holding the request (or drained since send) — owner
      // TX may still be draining before our pending/response can land.
      const egressQueued = queuedOnSend >= 32 * 1024 || channel.bufferedAmount >= 32 * 1024;
      const remainingBudget = pending.startedAt + 8_000 - now;
      const soleOwnerAllowOrigin = pending.allowOrigin
        && !pending.demandPending
        && pending.byteLength == null
        && this.isSolePreparedOwnerPeer(pending.peerId, epoch);
      // Narrow sole-owner grace: one bounded wait up to the existing 8s ceiling
      // while still awaiting the first in-band pending/response from that single
      // validated owner (egressQueued noted for traces). Not a blanket relax.
      const soleOwnerServiceWait = soleOwnerAllowOrigin && !pending.soleOwnerHeaderExtended;
      if (remainingBudget > 0 && (receivedRecently || queueMadeProgress || soleOwnerServiceWait)) {
        if (soleOwnerServiceWait) pending.soleOwnerHeaderExtended = true;
        p2pLog('prepared-owner:header-budget-extended', {
          receivedRecently,
          queueMadeProgress,
          ...(soleOwnerServiceWait ? { soleOwner: true, egressQueued } : {}),
        });
        pending.timer = window.setTimeout(
          () => this.onRequestHeaderTimeout(requestId, channel),
          remainingBudget,
        );
        return;
      }
    }
    this.rejectPending(requestId, new Error('Peer segment request timed out'), 'header');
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
    const requestOrdinal = typeof options.ordinal === 'number' && Number.isFinite(options.ordinal) && options.ordinal >= 0
      ? options.ordinal
      : ordinalFromSegmentKey(key);
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const startedAt = performance.now();
      const demandDeadline = startedAt + Math.max(1, Math.min(30_000, options.demandTimeoutMs ?? 30_000));
      const timer = window.setTimeout(() => this.onRequestHeaderTimeout(requestId, channel), timeoutMs);
      const onAbort = () => this.rejectPending(requestId, new Error('Peer segment request aborted'));
      this.pending.set(requestId, { peerId, chunks: [], byteLength: null, received: 0, resolve, reject, timer, startedAt, stallMs: this.requestTimeoutMs, demandPending: false, allowOrigin: options.allowOrigin === true && this.demandPeers.has(peerId), demandDeadline, onPending: options.allowOrigin ? options.onPending : undefined,
        countMediaPayload: !key.endsWith('|mp4meta-v1') && !key.endsWith('|hls-playlist-v1'),
        preparedOwnerEpoch: options.preparedOwnerEpoch,
        ...(typeof requestOrdinal === 'number' ? { ordinal: requestOrdinal } : {}),
        cleanupAbort: () => options.signal?.removeEventListener('abort', onAbort) });
      options.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        // Relative remaining expiry only for verified prepared cooperative origin.
        const ownerWaitBudgetMs = options.preparedOwnerEpoch && options.allowOrigin
          ? encodeOwnerWaitBudgetMs(demandDeadline - performance.now())
          : undefined;
        channel.send(JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'request',
          requestId,
          key,
          ...(options.allowOrigin ? { allowOrigin: true } : {}),
          ...(ownerWaitBudgetMs != null ? { ownerWaitBudgetMs } : {}),
        } satisfies ControlMessage));
        const pending = this.pending.get(requestId);
        if (pending?.preparedOwnerEpoch) pending.queuedOnSend = channel.bufferedAmount;
      } catch {
        this.rejectPending(requestId, new Error('Peer segment send failed'));
      }
    });
  }

  close() {
    for (const peerId of Array.from(this.channels.keys())) this.detachPeer(peerId);
    this.openedPeers.clear();
    this.unexpectedCloseObservers.clear();
    for (const requestId of Array.from(this.pending.keys())) this.rejectPending(requestId, new Error('Peer segment transport closed'));
    this.provider = null;
  }

  private notifyUnexpectedChannelClose(peerId: string) {
    for (const observer of this.unexpectedCloseObservers) observer(peerId);
  }

  private attachChannel(peerId: string, channel: RTCDataChannel) {
    p2pLog('channel:attach', { peerId, state: channel.readyState });
    const previous = this.channels.get(peerId);
    if (previous && previous !== channel) {
      this.compatiblePeers.delete(peerId);
      this.demandPeers.delete(peerId);
      this.cooperativePeers.delete(peerId);
      this.preparedSplitPeers.delete(peerId);
      // Replacement starts a new open epoch for this peer channel.
      this.openedPeers.delete(peerId);
      if (this.preparedReadyEpochByPeer.delete(peerId)) this.notifyPreparedReadiness();
      for (const [id, pending] of this.pending) {
        if (pending.peerId === peerId) this.rejectPending(id, new Error('Peer channel replaced'));
      }
      previous.onmessage = null;
      previous.onclose = null;
      previous.onerror = null;
      previous.onbufferedamountlow = null;
      if (previous.readyState !== 'closed') previous.close();
    }
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = this.lowWaterMark;
    channel.onbufferedamountlow = () => { void this.drainOutbound(channel); };
    channel.onmessage = (event) => { void this.handleMessage(peerId, channel, event.data as unknown); };
    const handleUnexpectedChannelDeath = (reason: 'close' | 'error') => {
      const mapped = this.channels.get(peerId) === channel;
      const hadOpened = this.openedPeers.has(peerId);
      const wasCompatible = this.compatiblePeers.has(peerId);
      // Lab 23419/37763: warm queues showed ready=closed without this event —
      // keep hadOpened/wasCompatible so recovery and traces can correlate.
      p2pLog(reason === 'error' ? 'channel:error' : 'channel:closed', {
        peerId,
        hadOpened,
        wasCompatible,
        unexpected: mapped,
      });
      if (!mapped) return;
      // Detach first so a subsequent onclose after onerror cannot double-notify.
      this.detachPeer(peerId, { clearOpened: false });
      if (hadOpened) this.notifyUnexpectedChannelClose(peerId);
    };
    channel.onclose = () => {
      handleUnexpectedChannelDeath('close');
    };
    channel.onerror = () => {
      handleUnexpectedChannelDeath('error');
    };
    channel.onopen = () => {
      this.openedPeers.add(peerId);
      p2pLog('channel:open', { peerId });
      this.sendHello(channel);
    };
    this.channels.set(peerId, channel);
    if (channel.readyState === 'open') this.openedPeers.add(peerId);
    this.sendHello(channel);
  }

  private buildHelloMessage(): ControlMessage {
    return {
      v: PROTOCOL_VERSION,
      type: 'hello',
      demandFill: true,
      cooperativeLoad: true,
      ...(this.localPreparedSplit ? { preparedSplit: true } : {}),
      ...(this.localPreparedSplit && this.localPreparedReadyEpoch
        ? { preparedReadyEpoch: this.localPreparedReadyEpoch }
        : {}),
    };
  }

  private sendHello(channel: RTCDataChannel) {
    if (channel.readyState !== 'open') return;
    try {
      channel.send(JSON.stringify(this.buildHelloMessage() satisfies ControlMessage));
    } catch {
      // Channel may close between the readyState check and send.
    }
  }

  private announceHelloToOpenChannels() {
    for (const channel of this.channels.values()) this.sendHello(channel);
  }

  private async handleMessage(peerId: string, channel: RTCDataChannel, data: unknown) {
    if (typeof data === 'string') {
      const message = parseControlMessage(data);
      if (!message) return;
      if (message.type === 'hello') {
        this.compatiblePeers.add(peerId);
        if (message.demandFill) this.demandPeers.add(peerId); else this.demandPeers.delete(peerId);
        if (message.cooperativeLoad && message.demandFill) this.cooperativePeers.add(peerId); else this.cooperativePeers.delete(peerId);
        const previousPreparedReadyEpoch = this.preparedReadyEpochByPeer.get(peerId);
        const preparedCapable = message.preparedSplit === true && message.demandFill === true;
        if (preparedCapable) {
          this.preparedSplitPeers.add(peerId);
          if (message.preparedReadyEpoch) {
            this.preparedReadyEpochByPeer.set(peerId, message.preparedReadyEpoch);
          } else {
            this.preparedReadyEpochByPeer.delete(peerId);
          }
        } else {
          this.preparedSplitPeers.delete(peerId);
          this.preparedReadyEpochByPeer.delete(peerId);
        }
        for (const [requestId, pending] of this.pending) {
          if (pending.peerId === peerId && pending.preparedOwnerEpoch && pending.preparedOwnerEpoch !== message.preparedReadyEpoch) {
            this.rejectPending(requestId, new DOMException('Prepared movie owner changed', 'AbortError'));
          }
        }
        if (previousPreparedReadyEpoch !== this.preparedReadyEpochByPeer.get(peerId)) this.notifyPreparedReadiness();
        p2pLog('channel:compatible', {
          peerId,
          availablePeers: this.availablePeers(),
          preparedSplit: preparedCapable,
          preparedReady: preparedCapable && Boolean(message.preparedReadyEpoch),
        });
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
      if (!pending || pending.peerId !== peerId) {
        return;
      }
      if (message.type === 'pending') {
        if (pending.allowOrigin && !pending.demandPending && pending.byteLength === null) {
          // Lifecycle fence: verified prepared-owner leases die with exact ready epoch.
          if (pending.preparedOwnerEpoch && !this.isPreparedOwnerCurrent(pending.peerId, pending.preparedOwnerEpoch)) {
            this.rejectPending(message.requestId, new DOMException('Prepared movie owner changed', 'AbortError'));
            return;
          }
          pending.demandPending = true;
          pending.onPending?.();
          window.clearTimeout(pending.timer);
          // First pending only: arm the existing 30s budget when provider reports a
          // valid ownerFillQueueDepth <= 2. Legacy/missing/invalid/deeper stay short.
          // Repeated pending must not renew (demandPending gate above).
          if (pending.preparedOwnerEpoch) {
            const rawDepth = message.ownerFillQueueDepth;
            const depth = parseOwnerFillQueueDepth(rawDepth);
            const accepted = depth != null && depth <= 2;
            // Sanitized decision trace only: depth or missing/invalid, accept/reject,
            // ordinal? — never keys, URLs, or peer/request ids.
            const firstPending: Record<string, unknown> = {
              decision: accepted ? 'accepted' : 'rejected',
              providerDepth: depth != null ? depth : (rawDepth === undefined ? 'missing' : 'invalid'),
            };
            if (typeof pending.ordinal === 'number' && Number.isFinite(pending.ordinal) && pending.ordinal >= 0) {
              firstPending.ordinal = pending.ordinal;
            }
            p2pLog('prepared-owner:first-pending', firstPending);
            if (accepted && depth != null) {
              pending.ownerFillQueueDepth = depth;
              pending.admittedAt = performance.now();
              pending.demandDeadline = pending.admittedAt + 30_000;
              this.logPreparedOwnerAdmittedFill(pending, 'armed', depth);
            }
          }
          pending.timer = window.setTimeout(
            () => this.rejectPending(message.requestId, new Error('Peer origin acquisition timed out')),
            Math.max(0, pending.demandDeadline - performance.now()),
          );
        }
      } else if (message.type === 'response') {
        const reservedBytes = Array.from(this.pending.values()).reduce((total, item) => total + (item.byteLength ?? 0), 0);
        if (pending.byteLength !== null || !Number.isSafeInteger(message.byteLength) || message.byteLength < 0 || message.byteLength > MAX_SEGMENT_BYTES || reservedBytes + message.byteLength > 64 * 1024 * 1024) {
          this.rejectPending(message.requestId, new Error('Peer returned an invalid segment size'));
          return;
        }
        pending.byteLength = message.byteLength;
        pending.startedAt = performance.now();
        // Prepared owner demand only: after a legitimate response, renew on the
        // active-transfer hard bound (≤30s) instead of discovery's 2.5s idle.
        // General/live/unprepared paths keep requestTimeoutMs discovery stall.
        if (pending.preparedOwnerEpoch) pending.stallMs = 30_000;
        this.refreshProgress(message.requestId, pending);
      } else if (message.type === 'complete') {
        if (pending.byteLength == null || pending.received !== pending.byteLength) {
          this.rejectPending(message.requestId, new Error('Peer returned an incomplete segment'));
          return;
        }
        window.clearTimeout(pending.timer);
        pending.cleanupAbort?.();
        if (pending.preparedOwnerEpoch && pending.admittedAt != null) {
          this.logPreparedOwnerAdmittedFill(pending, 'complete');
        }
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
    if (!pending || pending.peerId !== peerId || pending.byteLength == null) {
      return;
    }
    if (pending.received + chunk.byteLength > pending.byteLength) {
      this.rejectPending(requestId, new Error('Peer returned too much segment data'));
      return;
    }
    if (chunk.byteLength > 0 && pending.countMediaPayload) this.lastMovieBodyAt.set(channel, performance.now());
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

  /**
   * Under capped half-duplex ownership, starting CDN RX while the movie DC is
   * already above low-water freezes TX (42218 / 83271-class dataSent plateau:
   * queue between 128–512 KiB still admitted origin fills under the old
   * high-water gate). Defer allowOrigin *origin* acquisition until the send
   * buffer drains to low-water (default 128 KiB); earliest-ready prepared
   * admits keep high-water in sendWithCapacity. Cache-only replies and ready
   * prepared cache hits on allowOrigin requests skip this gate so a follower
   * tip already on disk can enter ordinal-priority TX while speculative later
   * CDN stays deferred (88295). Idle renews on bufferedAmount decrease; hard
   * bound is the caller's acquisition deadline.
   */
  private async waitForOutboundBudget(
    channel: RTCDataChannel,
    signal: AbortSignal,
    deadlineAt: number,
  ): Promise<void> {
    let previousBuffered = channel.bufferedAmount;
    let stallDeadline = Math.min(deadlineAt, performance.now() + 2_500);
    let deferred = false;
    for (;;) {
      if (signal.aborted || channel.readyState !== 'open' || !this.isDirect(channel)) {
        throw new Error('Peer segment has no direct ICE path');
      }
      if (performance.now() >= deadlineAt) {
        throw new Error('Peer acquisition cancelled');
      }
      const buffered = channel.bufferedAmount;
      if (buffered < previousBuffered) {
        stallDeadline = Math.min(deadlineAt, performance.now() + 2_500);
      }
      previousBuffered = buffered;
      if (buffered <= this.lowWaterMark) {
        if (deferred) {
          p2pLog('segment:outbound-defer-clear', {
            bufferedKB: Math.round(buffered / 1024),
            activeServes: this.activeServes,
          });
        }
        return;
      }
      if (performance.now() >= stallDeadline) {
        throw new Error('Peer segment channel remained congested');
      }
      if (!deferred) {
        deferred = true;
        p2pLog('segment:outbound-defer', {
          bufferedKB: Math.round(buffered / 1024),
          activeServes: this.activeServes,
        });
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 10));
    }
  }

  private async serveRequest(peerId: string, channel: RTCDataChannel, message: Extract<ControlMessage, { type: 'request' }>) {
    const serveOrdinal = ordinalFromSegmentKey(message.key);
    // Ready cache hit on an allowOrigin request must not wait on outbound budget:
    // a pre-aborted cache-only peek never joins origin / in-flight jobs (HLS + MP4).
    // Only true origin misses defer to low-water before claiming a serve slot.
    let readyCached: ArrayBuffer | null = null;
    if (message.allowOrigin === true && this.provider) {
      const peekAbort = new AbortController();
      peekAbort.abort();
      const peek = this.provider(message.key, {
        allowOrigin: false,
        signal: peekAbort.signal,
        onPending: () => {},
      }, peerId);
      if (peek != null && typeof (peek as Promise<ArrayBuffer | null>).then !== 'function') {
        readyCached = peek as ArrayBuffer;
      }
    }
    const preController = message.allowOrigin === true && !readyCached ? new AbortController() : null;
    const preAcquisitionTimer = preController
      ? window.setTimeout(() => preController.abort(), 30_000)
      : undefined;
    if (preController) {
      this.serveControllers.set(preController, { channel, requestId: message.requestId });
      try {
        await this.waitForOutboundBudget(channel, preController.signal, performance.now() + 30_000);
      } catch (error) {
        const err = error instanceof Error ? error : new Error('Segment provider failed');
        this.safeError(channel, message.requestId, err.message);
        return;
      } finally {
        if (preAcquisitionTimer !== undefined) window.clearTimeout(preAcquisitionTimer);
        this.serveControllers.delete(preController);
        preController.abort();
      }
    }
    if (this.activeServes >= 4) {
      this.safeError(channel, message.requestId, 'Peer is busy');
      return;
    }
    this.activeServes += 1;
    let reserved = 0;
    const controller = new AbortController();
    this.serveControllers.set(controller, { channel, requestId: message.requestId });
    const acquisitionTimer = window.setTimeout(() => controller.abort(), 30_000);
    try {
      let announced = false;
      // Authorized prepared lease only: matching ready epoch + valid relative budget → local monotonic deadline.
      const receivedAt = performance.now();
      const ownerWaitBudgetMs = message.allowOrigin === true
        && this.localPreparedReadyEpoch
        && this.preparedReadyEpochByPeer.get(peerId) === this.localPreparedReadyEpoch
        ? parseOwnerWaitBudgetMs(message.ownerWaitBudgetMs)
        : undefined;
      const ownerDemandDeadlineAt = ownerWaitBudgetMs != null
        ? receivedAt + ownerWaitBudgetMs
        : undefined;
      const data = readyCached ?? await this.provider?.(message.key, {
        allowOrigin: message.allowOrigin === true, signal: controller.signal,
        ...(ownerDemandDeadlineAt != null
          ? { ownerDemandDeadlineAt, ownerDemandLocal: false }
          : {}),
        onPending: (ownerFillQueueDepth?: number) => {
          if (!announced && message.allowOrigin === true && !controller.signal.aborted) {
            announced = true;
            // Forward finite numeric hints as-is; receiver admission validates 0..32.
            const payload: Extract<ControlMessage, { type: 'pending' }> = {
              v: 1,
              type: 'pending',
              requestId: message.requestId,
              ...(typeof ownerFillQueueDepth === 'number' && Number.isFinite(ownerFillQueueDepth)
                ? { ownerFillQueueDepth }
                : {}),
            };
            try { channel.send(JSON.stringify(payload)); } catch { controller.abort(); }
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
      // Prepared bodies use validated key ordinal for per-channel admit priority; unprepared stays FIFO/high-water.
      if (serveOrdinal != null) this.beginPreparedServe(channel, message.requestId, serveOrdinal);
      try {
        await this.sendWithCapacity(channel, JSON.stringify({ v: PROTOCOL_VERSION, type: 'response', requestId: message.requestId, byteLength: data.byteLength } satisfies ControlMessage), transferDeadline, controller.signal, serveOrdinal, 'response');
        const bytes = new Uint8Array(data);
        for (let offset = 0; offset < bytes.byteLength; offset += this.chunkSize) {
          if (controller.signal.aborted) throw new Error('Peer serve cancelled');
          if (performance.now() >= transferDeadline) throw new Error('Peer segment transfer exceeded its limit');
          const chunk = bytes.subarray(offset, Math.min(offset + this.chunkSize, bytes.byteLength));
          await this.sendWithCapacity(channel, encodeSegmentChunk(message.requestId, chunk), transferDeadline, controller.signal, serveOrdinal, 'body');
          if (!message.key.endsWith('|mp4meta-v1') && !message.key.endsWith('|hls-playlist-v1')) {
            this.sentMovieBytes.set(peerId, (this.sentMovieBytes.get(peerId) ?? 0) + chunk.byteLength);
          }
        }
        if (channel.readyState === 'open') await this.sendWithCapacity(channel, JSON.stringify({ v: PROTOCOL_VERSION, type: 'complete', requestId: message.requestId } satisfies ControlMessage), transferDeadline, controller.signal, serveOrdinal, 'complete');
      } finally {
        this.endPreparedServe(channel, message.requestId);
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Segment provider failed');
      this.safeError(channel, message.requestId, err.message);
    } finally {
      window.clearTimeout(acquisitionTimer);
      this.serveControllers.delete(controller);
      this.endPreparedServe(channel, message.requestId);
      controller.abort();
      this.outgoingBytes -= reserved;
      this.activeServes -= 1;
    }
  }

  private refreshProgress(requestId: string, pending: PendingRequest) {
    window.clearTimeout(pending.timer);
    const hardRemaining = 30_000 - (performance.now() - pending.startedAt);
    const remaining = Math.min(pending.stallMs, hardRemaining);
    // Arming hint for lab clear-reason counters (behavior unchanged).
    const timeoutKind: 'hard-cap' | 'stall' =
      hardRemaining <= pending.stallMs ? 'hard-cap' : 'stall';
    pending.timer = window.setTimeout(
      () => this.rejectPending(requestId, new Error('Peer segment request timed out'), timeoutKind),
      Math.max(0, remaining),
    );
  }

  /**
   * Admit one outbound frame under existing high/low water budgets.
   * Validated prepared ordinals share a per-channel waiter lane so an earlier ready
   * body enqueues before further later-body frames; later prepared body/complete only
   * fill up to lowWaterMark while an earlier waiter is present. Already-validated
   * response headers may admit at high water and outrank older-ordinal binary bodies
   * (not complete; not origin jobs). Unprepared (no ordinal) keeps the legacy
   * high-water loop and does not join ordinal priority.
   */
  private async sendWithCapacity(
    channel: RTCDataChannel,
    frame: string | ArrayBuffer,
    transferDeadline = performance.now() + 30_000,
    signal?: AbortSignal,
    mediaOrdinal?: number,
    frameKind: OutboundFrameKind = 'body',
  ) {
    const preparedOrdinal = typeof mediaOrdinal === 'number' && Number.isSafeInteger(mediaOrdinal) && mediaOrdinal >= 0
      ? mediaOrdinal
      : undefined;
    if (preparedOrdinal == null) {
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

    await new Promise<void>((resolve, reject) => {
      const waiter: OutboundFrameWaiter = {
        ordinal: preparedOrdinal,
        sequence: ++this.outboundSequence,
        kind: frameKind,
        frame,
        transferDeadline,
        signal,
        previousBuffered: channel.bufferedAmount,
        stallDeadline: Math.min(transferDeadline, performance.now() + 2_500),
        resolve,
        reject,
      };
      const queue = this.outboundWaiters.get(channel) ?? [];
      queue.push(waiter);
      this.outboundWaiters.set(channel, queue);
      void this.drainOutbound(channel);
    });
  }

  private beginPreparedServe(channel: RTCDataChannel, requestId: string, ordinal: number) {
    if (!Number.isSafeInteger(ordinal) || ordinal < 0) return;
    const active = this.activePreparedServes.get(channel) ?? new Map<string, number>();
    active.set(requestId, ordinal);
    this.activePreparedServes.set(channel, active);
  }

  private endPreparedServe(channel: RTCDataChannel, requestId: string) {
    const active = this.activePreparedServes.get(channel);
    if (!active) return;
    active.delete(requestId);
    if (active.size === 0) this.activePreparedServes.delete(channel);
  }

  private removeOutboundWaiter(channel: RTCDataChannel, waiter: OutboundFrameWaiter) {
    const queue = this.outboundWaiters.get(channel);
    if (!queue) return;
    const next = queue.filter((entry) => entry !== waiter);
    if (next.length === 0) this.outboundWaiters.delete(channel);
    else this.outboundWaiters.set(channel, next);
  }

  /**
   * Prefer a validated response header over an older-ordinal binary body; otherwise
   * earliest ordinal, then FIFO sequence. Complete never gets the response boost.
   */
  private outboundWaiterPrecedes(candidate: OutboundFrameWaiter, best: OutboundFrameWaiter): boolean {
    const bestOrdinal = best.ordinal;
    const candidateOrdinal = candidate.ordinal;
    if (
      candidate.kind === 'response'
      && best.kind === 'body'
      && candidateOrdinal != null
      && bestOrdinal != null
      && candidateOrdinal > bestOrdinal
    ) {
      return true;
    }
    if (
      best.kind === 'response'
      && candidate.kind === 'body'
      && bestOrdinal != null
      && candidateOrdinal != null
      && bestOrdinal > candidateOrdinal
    ) {
      return false;
    }
    if (bestOrdinal == null && candidateOrdinal == null) {
      return candidate.sequence < best.sequence;
    }
    if (candidateOrdinal == null) return false;
    if (bestOrdinal == null) return true;
    if (candidateOrdinal < bestOrdinal) return true;
    if (candidateOrdinal > bestOrdinal) return false;
    return candidate.sequence < best.sequence;
  }

  /** Earliest validated ordinal first; response may outrank older bodies; stable sequence for ties. */
  private pickOutboundWaiter(queue: OutboundFrameWaiter[]): OutboundFrameWaiter | null {
    if (queue.length === 0) return null;
    let best = queue[0]!;
    for (let index = 1; index < queue.length; index += 1) {
      const candidate = queue[index]!;
      if (this.outboundWaiterPrecedes(candidate, best)) best = candidate;
    }
    return best;
  }

  private earliestPreparedPriorityOrdinal(channel: RTCDataChannel, queue: OutboundFrameWaiter[]): number | undefined {
    let earliest: number | undefined;
    for (const waiter of queue) {
      if (waiter.ordinal == null) continue;
      if (earliest == null || waiter.ordinal < earliest) earliest = waiter.ordinal;
    }
    const active = this.activePreparedServes.get(channel);
    if (active) {
      for (const ordinal of active.values()) {
        if (earliest == null || ordinal < earliest) earliest = ordinal;
      }
    }
    return earliest;
  }

  private async drainOutbound(channel: RTCDataChannel) {
    if (this.outboundDraining.has(channel)) return;
    this.outboundDraining.add(channel);
    try {
      for (;;) {
        const queue = this.outboundWaiters.get(channel);
        if (!queue || queue.length === 0) return;

        let progress = false;
        const earliest = this.earliestPreparedPriorityOrdinal(channel, queue);
        const admissible: OutboundFrameWaiter[] = [];

        for (const waiter of [...queue]) {
          if (!this.outboundWaiters.get(channel)?.includes(waiter)) continue;
          if (waiter.signal?.aborted || channel.readyState !== 'open' || !this.isDirect(channel)) {
            this.removeOutboundWaiter(channel, waiter);
            waiter.reject(new Error('Peer segment has no direct ICE path'));
            progress = true;
            continue;
          }
          const buffered = channel.bufferedAmount;
          if (buffered < waiter.previousBuffered) {
            waiter.stallDeadline = Math.min(waiter.transferDeadline, performance.now() + 2_500);
          }
          waiter.previousBuffered = buffered;
          if (performance.now() >= waiter.stallDeadline) {
            this.removeOutboundWaiter(channel, waiter);
            waiter.reject(new Error('Peer segment channel remained congested'));
            progress = true;
            continue;
          }

          const isLaterPrepared = waiter.ordinal != null && earliest != null && waiter.ordinal > earliest;
          // Later body/complete stay behind low water so early bodies are not starved; response
          // headers may still fill to the hard high-water cap so a queued header can slip ahead.
          const waterMark = isLaterPrepared && waiter.kind !== 'response'
            ? this.lowWaterMark
            : this.highWaterMark;
          if (buffered <= waterMark) admissible.push(waiter);
        }

        // Among watermark-admissible frames: response may beat older bodies; else earliest ordinal.
        const selected = this.pickOutboundWaiter(admissible);
        if (selected) {
          try {
            if (typeof selected.frame === 'string') channel.send(selected.frame);
            else channel.send(selected.frame);
            this.removeOutboundWaiter(channel, selected);
            selected.resolve();
            progress = true;
            // Flush serve-loop microtasks so the earlier body can queue its next frame
            // before a later ordinal re-enters the admitter.
            await Promise.resolve();
          } catch (error) {
            if (!(error instanceof Error) || error.name !== 'OperationError' || channel.readyState !== 'open') {
              this.removeOutboundWaiter(channel, selected);
              selected.reject(error instanceof Error ? error : new Error('Peer segment send failed'));
              progress = true;
            }
          }
        }

        const remaining = this.outboundWaiters.get(channel);
        if (!remaining || remaining.length === 0) return;
        if (!progress) await new Promise<void>((resolve) => window.setTimeout(resolve, 10));
      }
    } finally {
      this.outboundDraining.delete(channel);
      if ((this.outboundWaiters.get(channel)?.length ?? 0) > 0) void this.drainOutbound(channel);
    }
  }

  private rejectPending(
    requestId: string,
    error: Error,
    _timeoutKind?: 'header' | 'stall' | 'hard-cap',
  ) {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pending.cleanupAbort?.();
    if (pending.preparedOwnerEpoch && pending.admittedAt != null) {
      this.logPreparedOwnerAdmittedFill(pending, this.classifyPreparedOwnerSettle(error));
    }
    this.pending.delete(requestId);
    try { this.channels.get(pending.peerId)?.send(JSON.stringify({ v: 1, type: 'cancel', requestId })); } catch { /* Closed peer. */ }
    pending.reject(error);
  }
}
