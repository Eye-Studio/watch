import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { createConferencePeerState, negotiationOwner, type ConferencePeerState, type ConferenceTransport, type MediaKind } from './model';
import {
  SEGMENT_DC_CLOSED_RECOVERY_MS,
  SEGMENT_DC_STALL_MS,
  segmentDcStallHasDirectIce,
  selectedIcePairTypes,
  shouldArmSegmentDcClosedRecovery,
  shouldArmSegmentDcStallRecovery,
  shouldFireSegmentDcClosedRecovery,
  shouldFireSegmentDcStallRecovery,
  shouldGrantFreshSegmentDcAttempt,
  type SegmentDcClosedRecoverySnapshot,
  type SegmentDcStallSnapshot,
} from './iceTransport';
import { describeConferenceSignal, type ConferenceSignal, type ConferenceSignalPayload } from './protocol';
import { inboundRtpBytes } from './rtpHealth';
import { PeerSegmentTransport } from './p2pSegmentTransport';
import { addCanonicalConferenceTransceivers, desiredSenderDirection, remoteReceivingTransceiver, replaceTrackWithPeerRebuildFallback, type ConferenceSenderLane } from './senderTrack';

const stunIceServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

type TurnCredentials = RTCIceServer & { ttlSec: number };

const negotiatedTransceiver = (pc: RTCPeerConnection, kind: MediaKind) => {
  const matching = pc.getTransceivers().filter((item) => item.receiver.track.kind === kind);
  return matching.find((item) => item.currentDirection != null)
    ?? matching.find((item) => item.mid != null)
    ?? matching[0];
};

export const useParticipantMedia = ({ socketRef, roomId, peerSocketIds, visibleVideoPeerIds, fullVideoPeerId, videoPanelVisible, largeParticipantTiles, receiveAudio, pushToTalkEnabled, onError }: {
  socketRef: React.RefObject<Socket | null> | { current: Socket | null };
  roomId: string | null;
  peerSocketIds: string[];
  visibleVideoPeerIds: string[];
  fullVideoPeerId: string | null;
  videoPanelVisible: boolean;
  largeParticipantTiles: boolean;
  receiveAudio: boolean;
  pushToTalkEnabled: boolean;
  onError: (message: string | null) => void;
}) => {
  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef(new Map<string, RTCPeerConnection>());
  const segmentTransportRef = useRef<PeerSegmentTransport | null>(null);
  if (!segmentTransportRef.current) segmentTransportRef.current = new PeerSegmentTransport();
  const makingOfferRef = useRef(new Set<string>());
  const reconnectTimersRef = useRef(new Map<string, number>());
  const connectionWatchdogsRef = useRef(new Map<string, number>());
  /**
   * Bounded watch-segments-v1 stall / open→closed recovery: negotiation-owner
   * only. Shares the attempt budget across both; one fresh attempt may be
   * re-granted after verified open+hello (never unbounded).
   */
  const segmentDcStallWatchdogsRef = useRef(new Map<string, {
    refresh: (iceHint?: { localType: string | null; remoteType: string | null }) => void;
    cancel: () => void;
  }>());
  const segmentDcStallAttemptedRef = useRef(new Set<string>());
  const segmentDcFreshAttemptGrantedRef = useRef(new Set<string>());
  const transportPollTimersRef = useRef(new Map<string, number>());
  const videoDisableTimersRef = useRef(new Map<string, number>());
  const reconnectAttemptsRef = useRef(new Map<string, number>());
  const fallbackFailuresRef = useRef(new Map<string, number>());
  const turnFallbackPeersRef = useRef(new Set<string>());
  const turnServersRef = useRef<RTCIceServer[]>([]);
  const turnLoadRef = useRef<Promise<boolean> | null>(null);
  const renegotiationTimersRef = useRef(new Map<string, number>());
  const preferencesRetryTimersRef = useRef(new Map<string, number>());
  const sentPreferencesRef = useRef(new Map<string, string>());
  const offerAnswerTimersRef = useRef(new Map<string, number>());
  const requestRenegotiationRef = useRef<(peerId: string) => void>(() => undefined);
  const rebuildPeerRef = useRef<(peerId: string, reason: string) => void>(() => undefined);
  const sendPreferencesRef = useRef<(peerId: string, force?: boolean) => void>(() => undefined);
  const peerStatesRef = useRef(new Map<string, ConferencePeerState>());
  const inboundRtpTimersRef = useRef(new Map<string, number>());
  const senderLanesRef = useRef(new Map<string, ConferenceSenderLane>());
  const senderOperationsRef = useRef(new Map<string, Promise<void>>());
  const signalOperationsRef = useRef(new Map<string, Promise<void>>());
  const reconcilePeerRef = useRef<(peerId: string) => void>(() => undefined);
  const peerSocketIdsRef = useRef(peerSocketIds);
  const pendingCandidatesRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const remoteCameraEnabledRef = useRef(new Map<string, boolean>());
  const visibleVideoPeerIdsRef = useRef(visibleVideoPeerIds);
  const fullVideoPeerIdRef = useRef(fullVideoPeerId);
  const videoPanelVisibleRef = useRef(videoPanelVisible);
  const largeParticipantTilesRef = useRef(largeParticipantTiles);
  const receiveAudioRef = useRef(receiveAudio);
  const cameraEnabledRef = useRef(false);
  const pushToTalkRestoreRef = useRef<boolean | null>(null);
  peerSocketIdsRef.current = peerSocketIds;
  visibleVideoPeerIdsRef.current = visibleVideoPeerIds;
  fullVideoPeerIdRef.current = fullVideoPeerId;
  videoPanelVisibleRef.current = videoPanelVisible;
  largeParticipantTilesRef.current = largeParticipantTiles;
  receiveAudioRef.current = receiveAudio;
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [remoteCameraEnabled, setRemoteCameraEnabled] = useState<Record<string, boolean>>({});
  const [peerTransports, setPeerTransports] = useState<Record<string, ConferenceTransport>>({});
  const [localVideoTransport, setLocalVideoTransport] = useState<ConferenceTransport | 'mixed' | null>(null);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [microphonePermissionGranted, setMicrophonePermissionGranted] = useState(false);
  const [pushToTalkActive, setPushToTalkActive] = useState(false);

  const conferenceLog = useCallback((event: string, details: Record<string, unknown> = {}) => {
    const important = new Set([
      'members:conference-sync', 'peer:create', 'peer:connected', 'peer:connection-lost',
      'peer:negotiated', 'peer:signal-error',
      'peer:stun-failure', 'turn:credentials-loaded', 'turn:unavailable', 'turn:fallback-enabled',
      'video:send-enabled', 'video:send-disabled', 'audio:send-enabled', 'audio:send-disabled',
      'video:receive-start', 'video:receive-muted', 'video:receive-ended',
      'video:receive-missing',
      'audio:receive-start', 'audio:receive-muted', 'audio:receive-ended',
      'video:send-start', 'video:send-stop', 'audio:send-start', 'audio:send-stop',
      'video:sender-peer-rebuild', 'audio:sender-peer-rebuild',
      'video:sender-config-error', 'audio:sender-config-error',
      'peer:segment-dc-stall',
      'peer:segment-dc-closed',
    ]);
    if (!important.has(event)) return;
    console.info('[Conference]', event, JSON.stringify({ local: socketRef.current?.id ?? null, roomId, ...details }));
  }, [roomId, socketRef]);

  const stateFor = useCallback((peerId: string) => {
    const current = peerStatesRef.current.get(peerId);
    if (current) return current;
    const created = createConferencePeerState(peerId);
    peerStatesRef.current.set(peerId, created);
    return created;
  }, []);

  const wantedVideoQuality = useCallback((peerId: string): 'off' | 'thumbnail' | 'medium' | 'full' => {
    if (fullVideoPeerIdRef.current === peerId) return 'full';
    if (visibleVideoPeerIdsRef.current.includes(peerId)) return largeParticipantTilesRef.current ? 'medium' : 'thumbnail';
    if (videoPanelVisibleRef.current && peerSocketIdsRef.current.slice(0, 3).includes(peerId)) return largeParticipantTilesRef.current ? 'medium' : 'thumbnail';
    return 'off';
  }, []);

  const syncLocalVideoTransport = useCallback(() => {
    const transports = new Set(Array.from(peerStatesRef.current.values())
      .filter((peer) => peer.send.video.enabled !== 'off')
      .map((peer) => peer.transport)
      .filter((transport): transport is 'stun' | 'turn' => transport === 'stun' || transport === 'turn'));
    const next = transports.size > 1 ? 'mixed' : transports.values().next().value ?? null;
    setLocalVideoTransport((current) => current === next ? current : next);
  }, []);

  const publishPeerTransport = useCallback((peerId: string, transport: ConferenceTransport) => {
    stateFor(peerId).transport = transport;
    setPeerTransports((current) => current[peerId] === transport ? current : { ...current, [peerId]: transport });
    syncLocalVideoTransport();
  }, [stateFor, syncLocalVideoTransport]);

  const monitorPeerTransport = useCallback((peerId: string, pc: RTCPeerConnection) => {
    const previous = transportPollTimersRef.current.get(peerId);
    if (previous != null) window.clearTimeout(previous);
    const poll = async () => {
      if (peersRef.current.get(peerId) !== pc || pc.connectionState === 'closed') return;
      const pair = await selectedIcePairTypes(pc).catch(() => null);
      if (pair) publishPeerTransport(peerId, pair.transport);
      // Late-selected direct ICE can appear after `connected`; refresh stall arm without TURN.
      if (pair?.transport === 'stun') {
        segmentDcStallWatchdogsRef.current.get(peerId)?.refresh({
          localType: pair.localType,
          remoteType: pair.remoteType,
        });
      } else {
        segmentDcStallWatchdogsRef.current.get(peerId)?.refresh();
      }
      transportPollTimersRef.current.set(peerId, window.setTimeout(() => { void poll(); }, 2000));
    };
    void poll();
  }, [publishPeerTransport]);

  const loadTurnServers = useCallback(async () => {
    if (turnServersRef.current.length) return true;
    if (turnLoadRef.current) return turnLoadRef.current;
    const socket = socketRef.current;
    if (!socket) return false;
    turnLoadRef.current = socket.timeout(4000).emitWithAck('participant:turn-credentials')
      .then((response: TurnCredentials | null) => {
        if (!response?.urls || !response.username || !response.credential) return false;
        turnServersRef.current = [{ urls: response.urls, username: response.username, credential: response.credential }];
        conferenceLog('turn:credentials-loaded', { ttlSec: response.ttlSec });
        return true;
      })
      .catch(() => false)
      .finally(() => { turnLoadRef.current = null; });
    return turnLoadRef.current;
  }, [conferenceLog, socketRef]);

  const recordConnectionFailure = useCallback(async (peerId: string, reason: string) => {
    const failures = (fallbackFailuresRef.current.get(peerId) ?? 0) + 1;
    fallbackFailuresRef.current.set(peerId, failures);
    conferenceLog('peer:stun-failure', { peerId, failures, reason });
    if (failures < 3 || turnFallbackPeersRef.current.has(peerId)) return false;
    if (!await loadTurnServers()) {
      conferenceLog('turn:unavailable', { peerId });
      return false;
    }
    turnFallbackPeersRef.current.add(peerId);
    conferenceLog('turn:fallback-enabled', { peerId, failures });
    return true;
  }, [conferenceLog, loadTurnServers]);

  const emitSignal = useCallback((to: string, data: ConferenceSignal) => {
    if (data.type !== 'candidate') conferenceLog('signal:send', { to, ...describeConferenceSignal(data) });
    socketRef.current?.emit('participant:signal', { to, data });
  }, [conferenceLog, socketRef]);

  const sendPreferences = useCallback((peerId: string, force = false) => {
    const previous = preferencesRetryTimersRef.current.get(peerId);
    const video = wantedVideoQuality(peerId);
    const audio = receiveAudioRef.current;
    const semanticKey = `${video}:${audio ? 1 : 0}`;
    if (!force && sentPreferencesRef.current.get(peerId) === semanticKey) return;
    if (previous != null) window.clearTimeout(previous);
    sentPreferencesRef.current.set(peerId, semanticKey);
    emitSignal(peerId, { type: 'media-preferences', video, audio });
    const timer = window.setTimeout(() => {
      preferencesRetryTimersRef.current.delete(peerId);
      if (roomId && peerSocketIdsRef.current.includes(peerId)) sendPreferencesRef.current(peerId, true);
    }, 800);
    preferencesRetryTimersRef.current.set(peerId, timer);
  }, [emitSignal, roomId, wantedVideoQuality]);
  sendPreferencesRef.current = sendPreferences;

  const monitorInboundRtp = useCallback((peerId: string, kind: MediaKind, receiver: RTCRtpReceiver) => {
    const key = `${peerId}:${kind}`;
    const previous = inboundRtpTimersRef.current.get(key);
    if (previous != null) window.clearTimeout(previous);
    let previousBytes: number | null = null;
    const startedAt = Date.now();
    let recoveryRequested = false;
    const check = async () => {
      if (receiver.track.readyState === 'ended' || peersRef.current.get(peerId)?.connectionState === 'closed') return;
      const bytes = await inboundRtpBytes(receiver, kind).catch(() => previousBytes ?? 0);
      const receiving = previousBytes != null && bytes > previousBytes;
      previousBytes = bytes;
      const peer = stateFor(peerId);
      const media = kind === 'audio' ? peer.receive.audio : peer.receive.video;
      if (receiving) {
        if (!media.active) {
          media.active = true;
          conferenceLog(`${kind}:receive-start`, { peerId, trackId: receiver.track.id, source: 'rtp-stats' });
          emitSignal(peerId, { type: 'media-receipt', kind, receiving: true });
        }
        fallbackFailuresRef.current.delete(peerId);
        inboundRtpTimersRef.current.delete(key);
        return;
      }
      if (kind === 'video' && !recoveryRequested && remoteCameraEnabledRef.current.get(peerId) === true && Date.now() - startedAt >= 5000) {
        recoveryRequested = true;
        conferenceLog('video:receive-missing', { peerId, trackId: receiver.track.id });
        requestRenegotiationRef.current(peerId);
      }
      inboundRtpTimersRef.current.set(key, window.setTimeout(() => { void check(); }, 400));
    };
    void check();
  }, [conferenceLog, emitSignal, stateFor]);

  const enqueueSenderOperation = useCallback((peerId: string, kind: MediaKind, operation: () => Promise<void>) => {
    const key = `${peerId}:${kind}`;
    const previous = senderOperationsRef.current.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    senderOperationsRef.current.set(key, current);
    void current.finally(() => {
      if (senderOperationsRef.current.get(key) === current) senderOperationsRef.current.delete(key);
    }).catch(() => undefined);
    return current;
  }, []);

  const enqueueSignalOperation = useCallback((peerId: string, operation: () => Promise<void>) => {
    const previous = signalOperationsRef.current.get(peerId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    signalOperationsRef.current.set(peerId, current);
    void current.finally(() => {
      if (signalOperationsRef.current.get(peerId) === current) signalOperationsRef.current.delete(peerId);
    }).catch(() => undefined);
    return current;
  }, []);

  const senderLaneFor = useCallback((peerId: string, kind: MediaKind, pc: RTCPeerConnection) => {
    const key = `${peerId}:${kind}`;
    const current = senderLanesRef.current.get(key);
    const remoteReceiving = remoteReceivingTransceiver(pc, kind);
    if (current?.pc === pc && current.transceiver.sender && (!remoteReceiving || current.transceiver === remoteReceiving)) return current;
    // A native peer can preserve its RTCPeerConnection while replacing the
    // active socket or adding a fresh offered m-line. Do not keep attaching the
    // local camera to the stale cached lane: answer on the exact m-line where
    // the remote SDP says it is ready to receive.
    const transceiver = remoteReceiving ?? negotiatedTransceiver(pc, kind);
    if (!transceiver) return null;
    const lane: ConferenceSenderLane = { pc, transceiver };
    senderLanesRef.current.set(key, lane);
    return lane;
  }, []);

  const configureVideoSender = useCallback((peerId: string) => enqueueSenderOperation(peerId, 'video', async () => {
    const pc = peersRef.current.get(peerId);
    const lane = pc ? senderLaneFor(peerId, 'video', pc) : null;
    if (!pc || !lane) return;
    const isCurrent = () => peersRef.current.get(peerId) === pc && pc.signalingState !== 'closed';
    if (!isCurrent()) return;
    const peer = stateFor(peerId);
    const quality = peer.send.video.requested;
    const receiveQuality = wantedVideoQuality(peerId);
    peer.receive.video.wanted = receiveQuality;
    const track = localStreamRef.current?.getVideoTracks()[0] ?? null;
    const nextTrack = cameraEnabledRef.current && quality !== 'off' ? track : null;
    const previousTrack = lane.transceiver.sender.track;
    const previousDirection = lane.transceiver.direction;
    try {
      const replacement = await replaceTrackWithPeerRebuildFallback({ lane, kind: 'video', track: nextTrack });
      if (replacement.peerRebuildRequired) {
        conferenceLog('video:sender-peer-rebuild', { peerId, trackId: nextTrack?.id ?? null });
        rebuildPeerRef.current(peerId, 'video-replace-track');
        return;
      }
    } catch (error) {
      conferenceLog('video:sender-config-error', { peerId, error: error instanceof Error ? error.message : String(error) });
      if (isCurrent()) requestRenegotiationRef.current(peerId);
      return;
    }
    if (!isCurrent()) return;
    // Keep the negotiated lane bidirectional. Actual traffic is controlled by
    // per-peer media preferences and replaceTrack(track/null); changing SDP
    // direction here can accidentally close the opposite side of the same lane.
    lane.transceiver.direction = desiredSenderDirection();
    const directionChanged = previousDirection !== lane.transceiver.direction;
    const effectiveQuality = cameraEnabledRef.current && track ? quality : 'off';
    const previousQuality = peer.send.video.enabled;
    if (previousQuality !== effectiveQuality) {
      conferenceLog(effectiveQuality === 'off' ? 'video:send-disabled' : 'video:send-enabled', { peerId, quality: effectiveQuality, trackId: track?.id ?? null });
      peer.send.video.enabled = effectiveQuality;
      if (effectiveQuality === 'off') peer.send.video.active = false;
      syncLocalVideoTransport();
    }
    if (track && quality !== 'off') {
      const sender = lane.transceiver.sender;
      const parameters = sender.getParameters();
      if (!parameters.encodings?.length) parameters.encodings = [{}];
      parameters.encodings[0].maxBitrate = quality === 'full' ? 1_500_000 : quality === 'medium' ? 320_000 : 110_000;
      parameters.encodings[0].maxFramerate = quality === 'full' ? 30 : quality === 'medium' ? 15 : 10;
      const { width = 640, height = 480 } = track.getSettings();
      const landscape = width >= height;
      const thumbnailScale = Math.max(width / (landscape ? 160 : 120), height / (landscape ? 120 : 160), 1);
      const mediumScale = Math.max(width / (landscape ? 320 : 240), height / (landscape ? 240 : 320), 1);
      parameters.encodings[0].scaleResolutionDownBy = quality === 'full' ? 1 : quality === 'medium' ? mediumScale : thumbnailScale;
      if (isCurrent()) {
        await sender.setParameters(parameters).catch(() => undefined);
      }
    }
    // A negotiated sendrecv lane accepts a new camera via replaceTrack without
    // another offer/answer cycle. Renegotiating here used to break the already
    // working first direction exactly when the second participant enabled video.
    // A newly attached source must be advertised even when currentDirection
    // claims that sending is allowed. Chromium can keep the old no-source SDP
    // lane alive after replaceTrack(null -> track), producing zero outbound RTP
    // until the next offer/answer cycle.
    const addedTrack = !previousTrack && Boolean(nextTrack);
    if ((directionChanged || addedTrack) && pc.signalingState === 'stable' && pc.currentRemoteDescription) {
      requestRenegotiationRef.current(peerId);
    }
  }), [conferenceLog, enqueueSenderOperation, senderLaneFor, stateFor, syncLocalVideoTransport, wantedVideoQuality]);

  const configureAudioSender = useCallback((peerId: string) => enqueueSenderOperation(peerId, 'audio', async () => {
    const pc = peersRef.current.get(peerId);
    const lane = pc ? senderLaneFor(peerId, 'audio', pc) : null;
    if (!pc || !lane) return;
    const isCurrent = () => peersRef.current.get(peerId) === pc && pc.signalingState !== 'closed';
    if (!isCurrent()) return;
    const peer = stateFor(peerId);
    peer.receive.audio.wanted = receiveAudioRef.current;
    const track = peer.send.audio.requested ? localStreamRef.current?.getAudioTracks()[0] ?? null : null;
    const previousTrack = lane.transceiver.sender.track;
    const previousDirection = lane.transceiver.direction;
    try {
      const replacement = await replaceTrackWithPeerRebuildFallback({ lane, kind: 'audio', track });
      if (replacement.peerRebuildRequired) {
        conferenceLog('audio:sender-peer-rebuild', { peerId, trackId: track?.id ?? null });
        rebuildPeerRef.current(peerId, 'audio-replace-track');
        return;
      }
    } catch (error) {
      conferenceLog('audio:sender-config-error', { peerId, error: error instanceof Error ? error.message : String(error) });
      if (isCurrent()) requestRenegotiationRef.current(peerId);
      return;
    }
    if (!isCurrent()) return;
    lane.transceiver.direction = desiredSenderDirection();
    const directionChanged = previousDirection !== lane.transceiver.direction;
    const sending = Boolean(track?.enabled);
    const wasSending = peer.send.audio.enabled;
    if (wasSending !== sending) {
      conferenceLog(sending ? 'audio:send-enabled' : 'audio:send-disabled', { peerId, trackId: track?.id ?? null, enabled: track?.enabled ?? false });
      peer.send.audio.enabled = sending;
      if (!sending) peer.send.audio.active = false;
    }
    const addedTrack = !previousTrack && Boolean(track);
    if ((directionChanged || addedTrack) && pc.signalingState === 'stable' && pc.currentRemoteDescription) {
      requestRenegotiationRef.current(peerId);
    }
  }), [conferenceLog, enqueueSenderOperation, senderLaneFor, stateFor]);

  const createPeer = useCallback((peerId: string) => {
    const existing = peersRef.current.get(peerId);
    if (existing) return existing;
    const relay = turnFallbackPeersRef.current.has(peerId) && turnServersRef.current.length > 0;
    const pc = new RTCPeerConnection({ iceServers: relay ? turnServersRef.current : stunIceServers, iceTransportPolicy: relay ? 'relay' : 'all' });
    let segmentDcStallTimer: number | null = null;
    let segmentDcStallArmedAt: number | null = null;
    let segmentDcRecoveryMode: 'stall' | 'closed' | null = null;
    const cancelSegmentDcStall = () => {
      if (segmentDcStallTimer != null) window.clearTimeout(segmentDcStallTimer);
      segmentDcStallTimer = null;
      segmentDcStallArmedAt = null;
      segmentDcRecoveryMode = null;
    };
    const pcSelectedIceHint = (): { localType: string | null; remoteType: string | null } | null => {
      const pair = pc.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
      if (!pair) return null;
      return { localType: pair.local.type ?? null, remoteType: pair.remote.type ?? null };
    };
    const segmentDcStallSnapshot = (
      iceHint?: { localType: string | null; remoteType: string | null },
    ): SegmentDcStallSnapshot => {
      const view = segmentTransportRef.current?.segmentChannelRecoveryView(peerId);
      // When the movie DC is detached, ICE types come from the still-connected PC
      // so hint-less statechange refreshes cannot cancel a valid closed recovery.
      const pcIce = pcSelectedIceHint();
      return {
        connectionState: pc.connectionState,
        currentGeneration: peersRef.current.get(peerId) === pc,
        isNegotiationOwner: negotiationOwner(socketRef.current?.id ?? '', peerId),
        alreadyAttempted: segmentDcStallAttemptedRef.current.has(peerId),
        localIceType: view?.localIceType ?? iceHint?.localType ?? pcIce?.localType ?? null,
        remoteIceType: view?.remoteIceType ?? iceHint?.remoteType ?? pcIce?.remoteType ?? null,
        channelReadyState: view?.readyState ?? null,
        helloCompatible: view?.helloCompatible === true,
      };
    };
    const segmentDcClosedSnapshot = (
      iceHint?: { localType: string | null; remoteType: string | null },
    ): SegmentDcClosedRecoverySnapshot => {
      const view = segmentTransportRef.current?.segmentChannelRecoveryView(peerId);
      return {
        ...segmentDcStallSnapshot(iceHint),
        hadOpened: view?.hadOpened === true,
        peerStillInRoom: peerSocketIdsRef.current.includes(peerId),
        // Watchdog is cancelled before intentional closePeer/detach; any armed
        // path here is an unexpected open→closed death while mapped.
        intentionalClose: false,
      };
    };
    const recoverSegmentDc = (reason: 'segment-dc-closed' | 'segment-dc-stall'): 'reopen-owner-dc' | 'rebuild-peer' => {
      // Prefer same-PC movie DC reopen from the negotiation owner while connected
      // (no camera/audio teardown). Fall back to generation-safe peer recreate.
      if (
        pc.connectionState === 'connected' &&
        negotiationOwner(socketRef.current?.id ?? '', peerId) &&
        segmentTransportRef.current?.reopenOwnerChannel(peerId, pc)
      ) {
        requestRenegotiationRef.current(peerId);
        return 'reopen-owner-dc';
      }
      rebuildPeerRef.current(peerId, reason);
      return 'rebuild-peer';
    };
    const refreshSegmentDcStall = (iceHint?: { localType: string | null; remoteType: string | null }) => {
      // Relay peers never serve watch-segments-v1; do not escalate this stall to TURN.
      if (relay) {
        cancelSegmentDcStall();
        return;
      }
      const view = segmentTransportRef.current?.segmentChannelRecoveryView(peerId);
      if (
        shouldGrantFreshSegmentDcAttempt({
          attempted: segmentDcStallAttemptedRef.current.has(peerId),
          freshAlreadyGranted: segmentDcFreshAttemptGrantedRef.current.has(peerId),
          channelReadyState: view?.readyState ?? null,
          helloCompatible: view?.helloCompatible === true,
        })
      ) {
        segmentDcStallAttemptedRef.current.delete(peerId);
        segmentDcFreshAttemptGrantedRef.current.add(peerId);
      }
      if (segmentDcStallAttemptedRef.current.has(peerId)) {
        cancelSegmentDcStall();
        return;
      }
      const stallSnapshot = segmentDcStallSnapshot(iceHint);
      const closedSnapshot = segmentDcClosedSnapshot(iceHint);
      const armClosed = shouldArmSegmentDcClosedRecovery(closedSnapshot);
      // Prefer closed recovery when the channel previously opened; otherwise stall.
      const armStall = !armClosed && shouldArmSegmentDcStallRecovery(stallSnapshot);
      if (!armClosed && !armStall) {
        // Hint-less null-ICE refreshes must not cancel an already-armed closed timer.
        if (
          segmentDcStallTimer != null &&
          segmentDcRecoveryMode === 'closed' &&
          iceHint == null &&
          !segmentDcStallHasDirectIce(stallSnapshot)
        ) {
          return;
        }
        cancelSegmentDcStall();
        return;
      }
      const nextMode = armClosed ? 'closed' : 'stall';
      const delayMs = armClosed ? SEGMENT_DC_CLOSED_RECOVERY_MS : SEGMENT_DC_STALL_MS;
      if (segmentDcStallTimer != null) {
        if (segmentDcRecoveryMode === nextMode) return;
        cancelSegmentDcStall();
      }
      segmentDcRecoveryMode = nextMode;
      segmentDcStallArmedAt = performance.now();
      segmentDcStallTimer = window.setTimeout(() => {
        segmentDcStallTimer = null;
        const armedAt = segmentDcStallArmedAt;
        const mode = segmentDcRecoveryMode;
        segmentDcStallArmedAt = null;
        segmentDcRecoveryMode = null;
        if (armedAt == null || peersRef.current.get(peerId) !== pc) return;
        if (segmentDcStallAttemptedRef.current.has(peerId)) return;
        const elapsed = performance.now() - armedAt;
        if (mode === 'closed') {
          const fireClosed = segmentDcClosedSnapshot(iceHint);
          if (!shouldFireSegmentDcClosedRecovery(fireClosed, elapsed)) return;
          segmentDcStallAttemptedRef.current.add(peerId);
          const recovery = recoverSegmentDc('segment-dc-closed');
          conferenceLog('peer:segment-dc-closed', {
            peerId,
            hadOpened: fireClosed.hadOpened,
            channelReadyState: fireClosed.channelReadyState,
            localIceType: fireClosed.localIceType,
            remoteIceType: fireClosed.remoteIceType,
            recovery,
          });
          return;
        }
        const fireStall = segmentDcStallSnapshot(iceHint);
        if (!shouldFireSegmentDcStallRecovery(fireStall, elapsed)) return;
        segmentDcStallAttemptedRef.current.add(peerId);
        const recovery = recoverSegmentDc('segment-dc-stall');
        conferenceLog('peer:segment-dc-stall', {
          peerId,
          channelReadyState: fireStall.channelReadyState,
          localIceType: fireStall.localIceType,
          remoteIceType: fireStall.remoteIceType,
          recovery,
        });
      }, delayMs);
    };
    segmentDcStallWatchdogsRef.current.set(peerId, { refresh: refreshSegmentDcStall, cancel: cancelSegmentDcStall });
    conferenceLog('peer:create', { peerId, transport: relay ? 'turn' : 'stun' });
    const peer = stateFor(peerId);
    const stream = localStreamRef.current;
    const videoTrack = cameraEnabledRef.current && peer.send.video.requested !== 'off' ? stream?.getVideoTracks()[0] ?? null : null;
    const audioTrack = peer.send.audio.requested ? stream?.getAudioTracks()[0] ?? null : null;
    const { video: videoLane, audio: audioLane } = addCanonicalConferenceTransceivers({ pc, stream, videoTrack, audioTrack });
    senderLanesRef.current.set(`${peerId}:video`, { pc, transceiver: videoLane });
    senderLanesRef.current.set(`${peerId}:audio`, { pc, transceiver: audioLane });
    segmentTransportRef.current?.attachPeer(peerId, pc, negotiationOwner(socketRef.current?.id ?? '', peerId));
    peer.connection = 'connecting';
    publishPeerTransport(peerId, 'connecting');
    pc.onicecandidate = (event) => {
      if (event.candidate) emitSignal(peerId, { type: 'candidate', candidate: event.candidate.toJSON() });
    };
    pc.ontrack = (event) => {
      conferenceLog('track:received', { peerId, kind: event.track.kind, trackId: event.track.id, muted: event.track.muted });
      const kind = event.track.kind as MediaKind;
      const receiver = pc.getReceivers().find((item) => item.track === event.track);
      const markStopped = (eventName: string) => {
        const media = kind === 'audio' ? stateFor(peerId).receive.audio : stateFor(peerId).receive.video;
        media.active = false;
        conferenceLog(eventName, { peerId, trackId: event.track.id });
        emitSignal(peerId, { type: 'media-receipt', kind, receiving: false });
      };
      event.track.onmute = () => markStopped(`${kind}:receive-muted`);
      event.track.onunmute = () => { if (receiver) monitorInboundRtp(peerId, kind, receiver); };
      event.track.onended = () => markStopped(`${kind}:receive-ended`);
      if (receiver) monitorInboundRtp(peerId, kind, receiver);
      setRemoteStreams((current) => {
        const remote = current[peerId] ?? new MediaStream();
        if (!remote.getTracks().some((track) => track.id === event.track.id)) remote.addTrack(event.track);
        return { ...current, [peerId]: remote };
      });
    };
    pc.onconnectionstatechange = () => {
      peer.connection = pc.connectionState === 'new' ? 'connecting' : pc.connectionState;
      refreshSegmentDcStall();
      if (pc.connectionState === 'connected') {
        conferenceLog('peer:connected', { peerId, transport: peer.transport });
        const connectionWatchdog = connectionWatchdogsRef.current.get(peerId);
        if (connectionWatchdog != null) window.clearTimeout(connectionWatchdog);
        connectionWatchdogsRef.current.delete(peerId);
        const retryTimer = reconnectTimersRef.current.get(peerId);
        if (retryTimer != null) window.clearTimeout(retryTimer);
        reconnectTimersRef.current.delete(peerId); reconnectAttemptsRef.current.delete(peerId);
        sendPreferencesRef.current(peerId);
        emitSignal(peerId, { type: 'media-state', camera: cameraEnabledRef.current });
        void configureVideoSender(peerId);
        void configureAudioSender(peerId);
        monitorPeerTransport(peerId, pc);
        refreshSegmentDcStall();
      }
      if (pc.connectionState !== 'connected' && pc.connectionState !== 'closed') publishPeerTransport(peerId, 'connecting');
      if (!['failed', 'disconnected'].includes(pc.connectionState) || reconnectTimersRef.current.has(peerId)) return;
      conferenceLog('peer:connection-lost', { peerId, state: pc.connectionState });
      const connectionWatchdog = connectionWatchdogsRef.current.get(peerId);
      if (connectionWatchdog != null) window.clearTimeout(connectionWatchdog);
      connectionWatchdogsRef.current.delete(peerId);
      const attempt = reconnectAttemptsRef.current.get(peerId) ?? 0;
      reconnectAttemptsRef.current.set(peerId, attempt + 1);
      const delay = pc.connectionState === 'failed' ? Math.min(500 * (2 ** attempt), 5000) : 2500;
      const timer = window.setTimeout(() => {
        reconnectTimersRef.current.delete(peerId);
        if (peersRef.current.get(peerId) !== pc || pc.connectionState === 'connected') return;
        void (async () => {
          await recordConnectionFailure(peerId, `ice:${pc.connectionState}`);
          pc.close(); peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId); makingOfferRef.current.delete(peerId);
          setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
          reconcilePeerRef.current(peerId);
        })();
      }, delay);
      reconnectTimersRef.current.set(peerId, timer);
    };
    pc.onsignalingstatechange = () => {
      conferenceLog('peer:signaling-state', { peerId, state: pc.signalingState });
      refreshSegmentDcStall();
    };
    pc.oniceconnectionstatechange = () => {
      conferenceLog('peer:ice-state', { peerId, state: pc.iceConnectionState });
      refreshSegmentDcStall();
    };
    peersRef.current.set(peerId, pc);
    const watchdog = window.setTimeout(() => {
      if (connectionWatchdogsRef.current.get(peerId) !== watchdog) return;
      connectionWatchdogsRef.current.delete(peerId);
      if (peersRef.current.get(peerId) !== pc || pc.connectionState === 'connected' || pc.connectionState === 'closed') return;
      void (async () => {
        await recordConnectionFailure(peerId, `watchdog:${pc.connectionState}/${pc.iceConnectionState}`);
        pc.close(); peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId); makingOfferRef.current.delete(peerId);
        setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
        reconcilePeerRef.current(peerId);
      })();
    }, 12000);
    connectionWatchdogsRef.current.set(peerId, watchdog);
    sendPreferencesRef.current(peerId);
    emitSignal(peerId, { type: 'media-state', camera: cameraEnabledRef.current });
    return pc;
  }, [conferenceLog, configureAudioSender, configureVideoSender, emitSignal, monitorInboundRtp, monitorPeerTransport, publishPeerTransport, recordConnectionFailure, socketRef, stateFor]);

  const offerTo = useCallback(async (peerId: string) => {
    if (makingOfferRef.current.has(peerId)) return;
    makingOfferRef.current.add(peerId);
    try {
      const pc = createPeer(peerId);
      if (pc.signalingState !== 'stable') return;
      await Promise.all([configureVideoSender(peerId), configureAudioSender(peerId)]);
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      emitSignal(peerId, { type: 'offer', sdp: offer });
      const previousAnswerTimer = offerAnswerTimersRef.current.get(peerId);
      if (previousAnswerTimer != null) window.clearTimeout(previousAnswerTimer);
      const answerTimer = window.setTimeout(() => {
        offerAnswerTimersRef.current.delete(peerId);
        const current = peersRef.current.get(peerId);
        if (current !== pc || current.signalingState !== 'have-local-offer') return;
        void current.setLocalDescription({ type: 'rollback' })
          .then(() => requestRenegotiationRef.current(peerId))
          .catch(() => {
            current.close(); peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId);
            window.setTimeout(() => reconcilePeerRef.current(peerId), 200);
          });
      }, 2500);
      offerAnswerTimersRef.current.set(peerId, answerTimer);
    } catch (error) {
      conferenceLog('peer:signal-error', {
        peerId,
        phase: 'offer',
        error: error instanceof Error ? error.message : String(error),
      });
      const pc = peersRef.current.get(peerId);
      if (pc && pc.signalingState !== 'closed') pc.close();
      peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId);
      window.setTimeout(() => reconcilePeerRef.current(peerId), 400);
    }
    finally { makingOfferRef.current.delete(peerId); }
  }, [conferenceLog, configureAudioSender, configureVideoSender, createPeer, emitSignal]);

  requestRenegotiationRef.current = (peerId: string) => {
    if (renegotiationTimersRef.current.has(peerId)) return;
    const timer = window.setTimeout(() => {
      renegotiationTimersRef.current.delete(peerId);
      const pc = peersRef.current.get(peerId);
      if (!pc || pc.connectionState === 'closed') return;
      const localId = socketRef.current?.id ?? '';
      if (!negotiationOwner(localId, peerId)) {
        conferenceLog('peer:request-renegotiation', { peerId, owner: peerId });
        emitSignal(peerId, { type: 'renegotiation-request' });
        return;
      }
      if (pc.signalingState !== 'stable' || makingOfferRef.current.has(peerId)) {
        requestRenegotiationRef.current(peerId);
        return;
      }
      conferenceLog('peer:renegotiate-for-track', { peerId });
      void offerTo(peerId);
    }, 180);
    renegotiationTimersRef.current.set(peerId, timer);
  };

  const closePeer = useCallback((peerId: string, forgetPreferences = false) => {
    conferenceLog('peer:close', { peerId, forgetPreferences });
    const retryTimer = reconnectTimersRef.current.get(peerId);
    if (retryTimer != null) window.clearTimeout(retryTimer);
    reconnectTimersRef.current.delete(peerId); reconnectAttemptsRef.current.delete(peerId);
    const renegotiationTimer = renegotiationTimersRef.current.get(peerId);
    if (renegotiationTimer != null) window.clearTimeout(renegotiationTimer);
    renegotiationTimersRef.current.delete(peerId);
    const preferencesRetryTimer = preferencesRetryTimersRef.current.get(peerId);
    if (preferencesRetryTimer != null) window.clearTimeout(preferencesRetryTimer);
    preferencesRetryTimersRef.current.delete(peerId);
    sentPreferencesRef.current.delete(peerId);
    const offerAnswerTimer = offerAnswerTimersRef.current.get(peerId);
    if (offerAnswerTimer != null) window.clearTimeout(offerAnswerTimer);
    offerAnswerTimersRef.current.delete(peerId);
    const connectionWatchdog = connectionWatchdogsRef.current.get(peerId);
    if (connectionWatchdog != null) window.clearTimeout(connectionWatchdog);
    connectionWatchdogsRef.current.delete(peerId);
    segmentDcStallWatchdogsRef.current.get(peerId)?.cancel();
    segmentDcStallWatchdogsRef.current.delete(peerId);
    const transportPollTimer = transportPollTimersRef.current.get(peerId);
    if (transportPollTimer != null) window.clearTimeout(transportPollTimer);
    transportPollTimersRef.current.delete(peerId);
    const videoDisableTimer = videoDisableTimersRef.current.get(peerId);
    if (videoDisableTimer != null) window.clearTimeout(videoDisableTimer);
    videoDisableTimersRef.current.delete(peerId);
    const peer = stateFor(peerId);
    peer.connection = 'closed'; peer.send.audio.enabled = false; peer.send.audio.active = false; peer.send.video.enabled = 'off'; peer.send.video.active = false;
    segmentTransportRef.current?.detachPeer(peerId);
    peersRef.current.get(peerId)?.close(); peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId); makingOfferRef.current.delete(peerId);
    (['audio', 'video'] as MediaKind[]).forEach((kind) => {
      senderLanesRef.current.delete(`${peerId}:${kind}`);
      senderOperationsRef.current.delete(`${peerId}:${kind}`);
    });
    (['audio', 'video'] as MediaKind[]).forEach((kind) => {
      const key = `${peerId}:${kind}`; const timer = inboundRtpTimersRef.current.get(key);
      if (timer != null) window.clearTimeout(timer); inboundRtpTimersRef.current.delete(key);
    });
    if (forgetPreferences) peerStatesRef.current.delete(peerId);
    if (forgetPreferences) remoteCameraEnabledRef.current.delete(peerId);
    if (forgetPreferences) { fallbackFailuresRef.current.delete(peerId); turnFallbackPeersRef.current.delete(peerId); }
    if (forgetPreferences) {
      segmentDcStallAttemptedRef.current.delete(peerId);
      segmentDcFreshAttemptGrantedRef.current.delete(peerId);
    }
    setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
    setRemoteCameraEnabled((current) => { const next = { ...current }; delete next[peerId]; return next; });
    setPeerTransports((current) => { const next = { ...current }; delete next[peerId]; return next; });
    syncLocalVideoTransport();
  }, [conferenceLog, stateFor, syncLocalVideoTransport]);

  rebuildPeerRef.current = (peerId: string, reason: string) => {
    if (!peerSocketIdsRef.current.includes(peerId)) return;
    conferenceLog('peer:close', { peerId, forgetPreferences: false, reason });
    closePeer(peerId);
    window.setTimeout(() => reconcilePeerRef.current(peerId), 200);
  };

  reconcilePeerRef.current = (peerId: string) => {
    if (!roomId || !peerSocketIdsRef.current.includes(peerId) || peersRef.current.has(peerId)) return;
    const video = wantedVideoQuality(peerId);
    const peer = stateFor(peerId);
    peer.visible = true; peer.receive.audio.wanted = receiveAudioRef.current; peer.receive.video.wanted = video;
    // Room peers also carry the independent binary segment DataChannel, even
    // when neither side currently requests conference audio/video.
    sendPreferencesRef.current(peerId);
    createPeer(peerId);
    requestRenegotiationRef.current(peerId);
  };

  const ensureTrack = useCallback(async (kind: 'audio' | 'video') => {
    const existing = localStreamRef.current?.getTracks().find((track) => track.kind === kind && track.readyState === 'live');
    if (existing) return existing;
    try {
      const captured = await navigator.mediaDevices.getUserMedia(kind === 'video' ? { video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 12, max: 15 } } } : { audio: true });
      const track = captured.getTracks()[0];
      if (!track) return null;
      if (kind === 'audio') setMicrophonePermissionGranted(true);
      track.enabled = false;
      const stream = localStreamRef.current ?? new MediaStream();
      stream.addTrack(track); localStreamRef.current = stream; setLocalStream(new MediaStream(stream.getTracks()));
      return track;
    } catch {
      onError(kind === 'video' ? 'Не удалось получить доступ к камере' : 'Не удалось получить доступ к микрофону');
      return null;
    }
  }, [onError]);

  const setCamera = useCallback(async (enabled: boolean) => {
    const track = await ensureTrack('video'); if (!track) return;
    track.enabled = enabled; cameraEnabledRef.current = enabled; setCameraEnabled(enabled);
    peersRef.current.forEach((_pc, peerId) => { void configureVideoSender(peerId); emitSignal(peerId, { type: 'media-state', camera: enabled }); });
  }, [configureVideoSender, emitSignal, ensureTrack]);

  const setMicrophone = useCallback(async (enabled: boolean) => {
    const track = await ensureTrack('audio'); if (!track) return;
    track.enabled = enabled; setMicrophoneEnabled(enabled);
    peersRef.current.forEach((_pc, peerId) => { void configureAudioSender(peerId); });
  }, [configureAudioSender, ensureTrack]);

  const handleSignal = useCallback(async (payload?: ConferenceSignalPayload) => {
    if (!payload?.from || !payload.data) return;
    const { from, data } = payload;
    if (data.type !== 'candidate') conferenceLog('signal:receive', { from, ...describeConferenceSignal(data) });
    if (data.type === 'media-preferences-ack') {
      if (data.video === wantedVideoQuality(from) && data.audio === receiveAudioRef.current) {
        const timer = preferencesRetryTimersRef.current.get(from);
        if (timer != null) window.clearTimeout(timer);
        preferencesRetryTimersRef.current.delete(from);
      } else {
        sendPreferencesRef.current(from, true);
      }
      return;
    }
    if (data.type === 'media-preferences') {
      emitSignal(from, { type: 'media-preferences-ack', video: data.video, audio: data.audio });
      emitSignal(from, { type: 'media-state', camera: cameraEnabledRef.current });
      const peer = stateFor(from);
      peer.send.video.requested = data.video;
      peer.send.audio.requested = data.audio;
      peer.receive.audio.wanted = receiveAudioRef.current;
      peer.receive.video.wanted = wantedVideoQuality(from);
      const hadPeer = peersRef.current.has(from);
      createPeer(from);
      if (!hadPeer && negotiationOwner(socketRef.current?.id ?? '', from)) void offerTo(from);
      else if (!peersRef.current.get(from)?.currentRemoteDescription && negotiationOwner(socketRef.current?.id ?? '', from)) requestRenegotiationRef.current(from);
      void configureAudioSender(from);
      const pendingVideoDisable = videoDisableTimersRef.current.get(from);
      if (pendingVideoDisable != null) window.clearTimeout(pendingVideoDisable);
      videoDisableTimersRef.current.delete(from);
      const track = localStreamRef.current?.getVideoTracks()[0];
      const wantsFull = Array.from(peerStatesRef.current.values()).some((state) => state.send.video.requested === 'full');
      if (track) void track.applyConstraints(wantsFull
        ? { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } }
        : { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 12, max: 15 } })
        .then(() => peersRef.current.forEach((_pc, peerId) => { void configureVideoSender(peerId); }))
        .catch(() => undefined);
      if (data.video === 'off') {
        videoDisableTimersRef.current.set(from, window.setTimeout(() => {
          videoDisableTimersRef.current.delete(from);
          if (stateFor(from).send.video.requested === 'off') void configureVideoSender(from);
        }, 500));
      } else {
        void configureVideoSender(from);
      }
      return;
    }
    if (data.type === 'media-state') {
      remoteCameraEnabledRef.current.set(from, data.camera);
      setRemoteCameraEnabled((current) => ({ ...current, [from]: data.camera }));
      const wanted = wantedVideoQuality(from);
      if (data.camera && wanted !== 'off') {
        const peer = stateFor(from);
        peer.receive.video.wanted = wanted;
        sendPreferencesRef.current(from);
        void configureVideoSender(from);
      }
      return;
    }
    if (data.type === 'media-receipt') {
      conferenceLog('media:receipt', { from, kind: data.kind, receiving: data.receiving });
      const peer = stateFor(from);
      if (data.kind === 'audio') peer.send.audio.active = data.receiving;
      else peer.send.video.active = data.receiving;
      conferenceLog(`${data.kind}:send-${data.receiving ? 'start' : 'stop'}`, { peerId: from, source: 'remote-rtp-receipt' });
      if ((!peer.send.audio.enabled || peer.send.audio.active) && (peer.send.video.enabled === 'off' || peer.send.video.active)) fallbackFailuresRef.current.delete(from);
      return;
    }
    if (data.type === 'renegotiation-request') {
      if (negotiationOwner(socketRef.current?.id ?? '', from)) requestRenegotiationRef.current(from);
      return;
    }
    await enqueueSignalOperation(from, async () => {
    try {
      const pc = createPeer(from);
      const isCurrent = () => peersRef.current.get(from) === pc && pc.signalingState !== 'closed';
      const isAnswerable = () => pc.signalingState === 'have-remote-offer';
      if (data.type === 'offer' && data.sdp) {
        const offerCollision = makingOfferRef.current.has(from) || pc.signalingState !== 'stable';
        const polite = !negotiationOwner(socketRef.current?.id ?? '', from);
        if (offerCollision && !polite) return;
        if (offerCollision) await pc.setLocalDescription({ type: 'rollback' });
        if (!isCurrent() || pc.signalingState !== 'stable') return;
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        if (!isCurrent() || !isAnswerable()) return;
        await Promise.all([configureVideoSender(from), configureAudioSender(from)]);
        if (!isCurrent() || !isAnswerable()) return;
        for (const candidate of pendingCandidatesRef.current.get(from) ?? []) {
          // Candidates can arrive late from an RTCPeerConnection generation
          // that the watchdog has already replaced. They must never tear down
          // the new, otherwise healthy generation.
          await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
        }
        pendingCandidatesRef.current.delete(from);
        const answer = await pc.createAnswer();
        if (!isCurrent() || !isAnswerable()) return;
        await pc.setLocalDescription(answer);
        if (!isCurrent()) return;
        const video = negotiatedTransceiver(pc, 'video');
        conferenceLog('peer:negotiated', { peerId: from, role: 'answerer', videoDirection: video?.currentDirection, requestedVideoDirection: video?.direction, videoTrack: Boolean(video?.sender.track) });
        emitSignal(from, { type: 'answer', sdp: answer }); return;
      }
      if (data.type === 'answer' && data.sdp) {
        if (pc.signalingState !== 'have-local-offer') return;
        const answerTimer = offerAnswerTimersRef.current.get(from);
        if (answerTimer != null) window.clearTimeout(answerTimer);
        offerAnswerTimersRef.current.delete(from);
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        if (!isCurrent()) return;
        const video = negotiatedTransceiver(pc, 'video');
        conferenceLog('peer:negotiated', { peerId: from, role: 'offerer', videoDirection: video?.currentDirection, videoTrack: Boolean(video?.sender.track) });
        for (const candidate of pendingCandidatesRef.current.get(from) ?? []) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
        }
        pendingCandidatesRef.current.delete(from); return;
      }
      if (data.type === 'candidate' && data.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => undefined);
        }
        else pendingCandidatesRef.current.set(from, [...(pendingCandidatesRef.current.get(from) ?? []), data.candidate]);
      }
    } catch (error) {
      conferenceLog('peer:signal-error', {
        peerId: from,
        phase: data.type,
        error: error instanceof Error ? error.message : String(error),
      });
      closePeer(from);
      window.setTimeout(() => reconcilePeerRef.current(from), 400);
    }
    });
  }, [closePeer, conferenceLog, configureAudioSender, configureVideoSender, createPeer, emitSignal, enqueueSignalOperation, offerTo, socketRef, stateFor, wantedVideoQuality]);

  const removePeer = useCallback((peerId: string) => {
    closePeer(peerId, true);
  }, [closePeer]);

  // Subscribe before the first local reconciliation emits preferences/offers.
  // Otherwise a freshly joined client can miss the existing peer's immediate
  // preferences and answer without attaching its camera/microphone tracks.
  useEffect(() => {
    const socket = socketRef.current; if (!socket) return;
    socket.on('participant:signal', handleSignal);
    return () => { socket.off('participant:signal', handleSignal); };
  }, [handleSignal, roomId, socketRef]);

  useEffect(() => {
    conferenceLog('subscriptions:local-change', { peers: peerSocketIds, visibleVideoPeerIds, fullVideoPeerId, receiveAudio });
    peerSocketIds.forEach((peerId) => {
      const video = wantedVideoQuality(peerId);
      const peer = stateFor(peerId);
      peer.visible = true; peer.receive.audio.wanted = receiveAudio; peer.receive.video.wanted = video;
      sendPreferencesRef.current(peerId);
      if (!peersRef.current.has(peerId)) {
        createPeer(peerId);
        if (negotiationOwner(socketRef.current?.id ?? '', peerId)) void offerTo(peerId);
      } else {
        void configureVideoSender(peerId);
        void configureAudioSender(peerId);
      }
    });
  }, [closePeer, conferenceLog, configureAudioSender, configureVideoSender, createPeer, emitSignal, fullVideoPeerId, largeParticipantTiles, offerTo, peerSocketIds, receiveAudio, socketRef, stateFor, videoPanelVisible, visibleVideoPeerIds, wantedVideoQuality]);

  useEffect(() => {
    conferenceLog('members:conference-sync', { peers: peerSocketIds });
  }, [conferenceLog, peerSocketIds]);

  useEffect(() => {
    if (!roomId) {
      reconnectTimersRef.current.forEach((timer) => window.clearTimeout(timer)); reconnectTimersRef.current.clear(); reconnectAttemptsRef.current.clear();
      connectionWatchdogsRef.current.forEach((timer) => window.clearTimeout(timer)); connectionWatchdogsRef.current.clear();
      segmentDcStallWatchdogsRef.current.forEach(({ cancel }) => cancel()); segmentDcStallWatchdogsRef.current.clear();
      segmentDcStallAttemptedRef.current.clear();
      segmentDcFreshAttemptGrantedRef.current.clear();
      transportPollTimersRef.current.forEach((timer) => window.clearTimeout(timer)); transportPollTimersRef.current.clear();
      videoDisableTimersRef.current.forEach((timer) => window.clearTimeout(timer)); videoDisableTimersRef.current.clear();
      renegotiationTimersRef.current.forEach((timer) => window.clearTimeout(timer)); renegotiationTimersRef.current.clear();
      preferencesRetryTimersRef.current.forEach((timer) => window.clearTimeout(timer)); preferencesRetryTimersRef.current.clear();
      sentPreferencesRef.current.clear();
      offerAnswerTimersRef.current.forEach((timer) => window.clearTimeout(timer)); offerAnswerTimersRef.current.clear();
      segmentTransportRef.current?.close();
      segmentTransportRef.current = new PeerSegmentTransport();
      peersRef.current.forEach((pc) => pc.close()); peersRef.current.clear(); makingOfferRef.current.clear(); peerStatesRef.current.clear(); fallbackFailuresRef.current.clear(); turnFallbackPeersRef.current.clear(); turnServersRef.current = []; pendingCandidatesRef.current.clear(); remoteCameraEnabledRef.current.clear(); senderLanesRef.current.clear(); senderOperationsRef.current.clear(); signalOperationsRef.current.clear(); setRemoteStreams({}); setRemoteCameraEnabled({}); setPeerTransports({}); setLocalVideoTransport(null);
      localStreamRef.current?.getTracks().forEach((track) => track.stop()); localStreamRef.current = null; setLocalStream(null);
      setCameraEnabled(false); setMicrophoneEnabled(false);
      return;
    }
    Array.from(peersRef.current.keys()).forEach((peerId) => { if (!peerSocketIds.includes(peerId)) removePeer(peerId); });
  }, [conferenceLog, peerSocketIds, removePeer, roomId]);

  // Open→closed mesh death: transport onclose/onerror refreshes the shared DC recovery watchdog.
  useEffect(() => {
    if (!roomId) return;
    const transport = segmentTransportRef.current;
    if (!transport) return;
    return transport.observeUnexpectedChannelClose((closedPeerId) => {
      if (!peerSocketIdsRef.current.includes(closedPeerId)) return;
      const pc = peersRef.current.get(closedPeerId);
      if (!pc) return;
      // Channel is already detached; read direct ICE from the still-mapped PC so
      // closed recovery can arm without waiting for the next stats poll.
      const pair = pc.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
      if (pair) {
        segmentDcStallWatchdogsRef.current.get(closedPeerId)?.refresh({
          localType: pair.local.type ?? null,
          remoteType: pair.remote.type ?? null,
        });
        return;
      }
      void selectedIcePairTypes(pc).then((statsPair) => {
        if (peersRef.current.get(closedPeerId) !== pc) return;
        if (statsPair) {
          segmentDcStallWatchdogsRef.current.get(closedPeerId)?.refresh({
            localType: statsPair.localType,
            remoteType: statsPair.remoteType,
          });
          return;
        }
        segmentDcStallWatchdogsRef.current.get(closedPeerId)?.refresh();
      }).catch(() => {
        if (peersRef.current.get(closedPeerId) !== pc) return;
        segmentDcStallWatchdogsRef.current.get(closedPeerId)?.refresh();
      });
    });
  }, [roomId]);

  useEffect(() => {
    if (!navigator.permissions?.query) return;
    let permission: PermissionStatus | null = null;
    const syncPermission = () => setMicrophonePermissionGranted(permission?.state === 'granted');
    void navigator.permissions.query({ name: 'microphone' as PermissionName }).then((status) => {
      permission = status; syncPermission(); status.addEventListener('change', syncPermission);
    }).catch(() => undefined);
    return () => { permission?.removeEventListener('change', syncPermission); };
  }, []);

  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (!pushToTalkEnabled || !roomId || !microphonePermissionGranted || event.code !== 'KeyV' || event.repeat || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      pushToTalkRestoreRef.current = microphoneEnabled;
      setPushToTalkActive(true);
      void setMicrophone(!microphoneEnabled);
    };
    const restore = () => {
      const restoreTo = pushToTalkRestoreRef.current;
      if (restoreTo == null) return;
      pushToTalkRestoreRef.current = null;
      setPushToTalkActive(false);
      void setMicrophone(restoreTo);
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.code !== 'KeyV' || pushToTalkRestoreRef.current == null) return;
      event.preventDefault();
      restore();
    };
    window.addEventListener('keydown', onDown); window.addEventListener('keyup', onUp);
    window.addEventListener('blur', restore);
    return () => { window.removeEventListener('keydown', onDown); window.removeEventListener('keyup', onUp); window.removeEventListener('blur', restore); };
  }, [microphoneEnabled, microphonePermissionGranted, pushToTalkEnabled, roomId, setMicrophone]);

  useEffect(() => () => {
    segmentTransportRef.current?.close();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    peersRef.current.forEach((pc) => pc.close());
    reconnectTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    connectionWatchdogsRef.current.forEach((timer) => window.clearTimeout(timer));
    segmentDcStallWatchdogsRef.current.forEach(({ cancel }) => cancel());
    transportPollTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    videoDisableTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    renegotiationTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    preferencesRetryTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    sentPreferencesRef.current.clear();
    offerAnswerTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    inboundRtpTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    senderLanesRef.current.clear();
    senderOperationsRef.current.clear();
    signalOperationsRef.current.clear();
  }, []);

  return { localStream, remoteStreams, remoteCameraEnabled, peerTransports, localVideoTransport, cameraEnabled, microphoneEnabled, microphonePermissionGranted, pushToTalkActive, segmentTransport: segmentTransportRef.current, setCamera, setMicrophone };
};
