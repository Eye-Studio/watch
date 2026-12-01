import type { ConferenceTransport } from './model';

/**
 * Lab 13976: PC reaches `connected` with a healthy direct selected pair while
 * `watch-segments-v1` stays `connecting` (bytes 0). Ordinary ICE watchdogs
 * cancel on `connected`, so recover via one generation-scoped peer rebuild —
 * never TURN for this case.
 */
export const SEGMENT_DC_STALL_MS = 4_000;

/**
 * Browser pair 23419/37763: channel previously reached `open` (often
 * compatible) then closed while both peers remain in the room. Stall recovery
 * disarms on open+hello, so recover via a short debounce + one owner rebuild.
 */
export const SEGMENT_DC_CLOSED_RECOVERY_MS = 1_000;

export const isDirectIceCandidateType = (type: string | null | undefined): boolean =>
  type === 'host' || type === 'srflx' || type === 'prflx';

/** Inputs for the segment data-channel stall predicate (sanitized; no addresses). */
export type SegmentDcStallSnapshot = {
  connectionState: string;
  /** Current PC generation still mapped for this peer. */
  currentGeneration: boolean;
  /** Negotiation owner creates the channel — prefer a single initiator. */
  isNegotiationOwner: boolean;
  /** One rebuild across replacement generations for this peer membership. */
  alreadyAttempted: boolean;
  localIceType: string | null;
  remoteIceType: string | null;
  /** `null` when no segment channel is attached yet. */
  channelReadyState: string | null;
  /** True after open + protocol hello (compatible mesh peer). */
  helloCompatible: boolean;
};

/** Inputs for open→closed segment-DC recovery (shares attempt budget with stall). */
export type SegmentDcClosedRecoverySnapshot = SegmentDcStallSnapshot & {
  /** Channel reached `open` earlier in this peer membership. */
  hadOpened: boolean;
  /** Remote socket still listed in the current room roster. */
  peerStillInRoom: boolean;
  /** True for cleanup / leave / transport teardown closes — never rebuild. */
  intentionalClose: boolean;
};

/** Direct host/srflx/prflx pair — never relay for this recovery path. */
export const segmentDcStallHasDirectIce = (snapshot: Pick<SegmentDcStallSnapshot, 'localIceType' | 'remoteIceType'>): boolean =>
  isDirectIceCandidateType(snapshot.localIceType) && isDirectIceCandidateType(snapshot.remoteIceType);

/**
 * Healthy movie DC requires both an open channel and a live hello. Stale hello
 * on a closed/missing channel must never look healthy (labs 23419/37763).
 */
export const segmentDcChannelIsHealthy = (
  snapshot: Pick<SegmentDcStallSnapshot, 'channelReadyState' | 'helloCompatible'>,
): boolean => snapshot.channelReadyState === 'open' && snapshot.helloCompatible;

/**
 * After a recovery attempt succeeds (open+hello), grant one fresh unexpected-close
 * attempt for this peer membership — never unbounded.
 */
export const shouldGrantFreshSegmentDcAttempt = (options: {
  attempted: boolean;
  freshAlreadyGranted: boolean;
  channelReadyState: string | null;
  helloCompatible: boolean;
}): boolean =>
  options.attempted &&
  !options.freshAlreadyGranted &&
  segmentDcChannelIsHealthy({
    channelReadyState: options.channelReadyState,
    helloCompatible: options.helloCompatible,
  });

/**
 * Arm / keep a single stall timer only while the PC is connected on a direct
 * pair without a healthy open+hello movie DC.
 */
export const shouldArmSegmentDcStallRecovery = (snapshot: SegmentDcStallSnapshot): boolean =>
  snapshot.currentGeneration &&
  snapshot.connectionState === 'connected' &&
  snapshot.isNegotiationOwner &&
  !snapshot.alreadyAttempted &&
  segmentDcStallHasDirectIce(snapshot) &&
  !segmentDcChannelIsHealthy(snapshot);

/** Fire only after the armed stall window; same guards as arming. */
export const shouldFireSegmentDcStallRecovery = (
  snapshot: SegmentDcStallSnapshot,
  elapsedMs: number,
  stallMs: number = SEGMENT_DC_STALL_MS,
): boolean => shouldArmSegmentDcStallRecovery(snapshot) && elapsedMs >= stallMs;

/**
 * Arm only after an unexpected open→closed death while the PC stays connected,
 * the peer remains in-room, and the channel is not currently healthy.
 * Cleanup / leave / intentional teardown must set `intentionalClose`.
 */
export const shouldArmSegmentDcClosedRecovery = (snapshot: SegmentDcClosedRecoverySnapshot): boolean =>
  snapshot.hadOpened &&
  snapshot.peerStillInRoom &&
  !snapshot.intentionalClose &&
  shouldArmSegmentDcStallRecovery(snapshot);

/** Fire only after the closed-channel debounce; same guards as arming. */
export const shouldFireSegmentDcClosedRecovery = (
  snapshot: SegmentDcClosedRecoverySnapshot,
  elapsedMs: number,
  debounceMs: number = SEGMENT_DC_CLOSED_RECOVERY_MS,
): boolean => shouldArmSegmentDcClosedRecovery(snapshot) && elapsedMs >= debounceMs;

/** Sanitized selected ICE pair: candidate types only (never addresses/URLs). */
export type SanitizedSelectedIcePair = {
  transport: ConferenceTransport;
  localType: string | null;
  remoteType: string | null;
};

const selectedIceCandidatePair = async (pc: RTCPeerConnection) => {
  const stats = await pc.getStats();
  let selectedPairId: string | undefined;
  let fallbackPairId: string | undefined;
  stats.forEach((report) => {
    if (report.type === 'transport' && report.selectedCandidatePairId) selectedPairId = report.selectedCandidatePairId;
    if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) fallbackPairId = report.id;
  });
  const pair = stats.get(selectedPairId ?? fallbackPairId ?? '');
  if (!pair) return null;
  const local = stats.get(pair.localCandidateId);
  const remote = stats.get(pair.remoteCandidateId);
  if (!local || !remote) return null;
  return { local, remote };
};

export const selectedIcePairTypes = async (pc: RTCPeerConnection): Promise<SanitizedSelectedIcePair | null> => {
  const pair = await selectedIceCandidatePair(pc);
  if (!pair) return null;
  const localType = typeof pair.local.candidateType === 'string' ? pair.local.candidateType : null;
  const remoteType = typeof pair.remote.candidateType === 'string' ? pair.remote.candidateType : null;
  const transport: ConferenceTransport =
    localType === 'relay' || remoteType === 'relay' ? 'turn' : 'stun';
  return { transport, localType, remoteType };
};

export const selectedIceTransport = async (pc: RTCPeerConnection): Promise<ConferenceTransport | null> => {
  const pair = await selectedIcePairTypes(pc);
  return pair?.transport ?? null;
};
