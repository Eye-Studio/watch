import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { SignalData } from '../types/watch';

type VideoSubscription = 'off' | 'thumbnail' | 'full';
type ConferenceSignal = SignalData | { type: 'media-preferences'; video: VideoSubscription; audio: boolean } | { type: 'media-state'; camera: boolean };
type SignalPayload = { from: string; data: ConferenceSignal };

const iceServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

export const useParticipantMedia = ({ socketRef, roomId, peerSocketIds, visibleVideoPeerIds, fullVideoPeerId, receiveAudio, onError }: {
  socketRef: React.RefObject<Socket | null> | { current: Socket | null };
  roomId: string | null;
  peerSocketIds: string[];
  visibleVideoPeerIds: string[];
  fullVideoPeerId: string | null;
  receiveAudio: boolean;
  onError: (message: string | null) => void;
}) => {
  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef(new Map<string, RTCPeerConnection>());
  const makingOfferRef = useRef(new Set<string>());
  const reconnectTimersRef = useRef(new Map<string, number>());
  const reconnectAttemptsRef = useRef(new Map<string, number>());
  const reconcilePeerRef = useRef<(peerId: string) => void>(() => undefined);
  const peerSocketIdsRef = useRef(peerSocketIds);
  const pendingCandidatesRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const remoteVideoRequestsRef = useRef(new Map<string, VideoSubscription>());
  const remoteAudioRequestsRef = useRef(new Set<string>());
  const visibleVideoPeerIdsRef = useRef(visibleVideoPeerIds);
  const fullVideoPeerIdRef = useRef(fullVideoPeerId);
  const receiveAudioRef = useRef(receiveAudio);
  const cameraEnabledRef = useRef(false);
  peerSocketIdsRef.current = peerSocketIds;
  visibleVideoPeerIdsRef.current = visibleVideoPeerIds;
  fullVideoPeerIdRef.current = fullVideoPeerId;
  receiveAudioRef.current = receiveAudio;
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [remoteCameraEnabled, setRemoteCameraEnabled] = useState<Record<string, boolean>>({});
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [microphonePermissionGranted, setMicrophonePermissionGranted] = useState(false);
  const [pushToTalkActive, setPushToTalkActive] = useState(false);

  const emitSignal = useCallback((to: string, data: ConferenceSignal) => {
    socketRef.current?.emit('participant:signal', { to, data });
  }, [socketRef]);

  const configureVideoSender = useCallback(async (peerId: string) => {
    const pc = peersRef.current.get(peerId);
    const sender = pc?.getTransceivers().find((item) => item.receiver.track.kind === 'video')?.sender;
    if (!sender) return;
    const quality = remoteVideoRequestsRef.current.get(peerId) ?? 'off';
    const track = localStreamRef.current?.getVideoTracks()[0] ?? null;
    await sender.replaceTrack(cameraEnabledRef.current && quality !== 'off' ? track : null);
    if (!track || quality === 'off') return;
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) parameters.encodings = [{}];
    parameters.encodings[0].maxBitrate = quality === 'full' ? 1_500_000 : 110_000;
    parameters.encodings[0].maxFramerate = quality === 'full' ? 30 : 10;
    const { width = 640, height = 480 } = track.getSettings();
    const landscape = width >= height;
    const thumbnailScale = Math.max(width / (landscape ? 160 : 120), height / (landscape ? 120 : 160), 1);
    parameters.encodings[0].scaleResolutionDownBy = quality === 'full' ? 1 : thumbnailScale;
    await sender.setParameters(parameters).catch(() => undefined);
  }, []);

  const configureAudioSender = useCallback(async (peerId: string) => {
    const pc = peersRef.current.get(peerId);
    const sender = pc?.getTransceivers().find((item) => item.receiver.track.kind === 'audio')?.sender;
    if (!sender) return;
    const track = remoteAudioRequestsRef.current.has(peerId) ? localStreamRef.current?.getAudioTracks()[0] ?? null : null;
    await sender.replaceTrack(track);
  }, []);

  const createPeer = useCallback((peerId: string) => {
    const existing = peersRef.current.get(peerId);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers });
    const video = pc.addTransceiver('video', { direction: 'sendrecv' });
    const audio = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const stream = localStreamRef.current;
    void audio.sender.replaceTrack(remoteAudioRequestsRef.current.has(peerId) ? stream?.getAudioTracks()[0] ?? null : null);
    const requestedQuality = remoteVideoRequestsRef.current.get(peerId) ?? 'off';
    void video.sender.replaceTrack(cameraEnabledRef.current && requestedQuality !== 'off' ? stream?.getVideoTracks()[0] ?? null : null);
    pc.onicecandidate = (event) => {
      if (event.candidate) emitSignal(peerId, { type: 'candidate', candidate: event.candidate.toJSON() });
    };
    pc.ontrack = (event) => {
      setRemoteStreams((current) => {
        const remote = current[peerId] ?? new MediaStream();
        if (!remote.getTracks().some((track) => track.id === event.track.id)) remote.addTrack(event.track);
        return { ...current, [peerId]: remote };
      });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        const retryTimer = reconnectTimersRef.current.get(peerId);
        if (retryTimer != null) window.clearTimeout(retryTimer);
        reconnectTimersRef.current.delete(peerId); reconnectAttemptsRef.current.delete(peerId);
        const requested = fullVideoPeerIdRef.current === peerId ? 'full' : visibleVideoPeerIdsRef.current.includes(peerId) ? 'thumbnail' : 'off';
        emitSignal(peerId, { type: 'media-preferences', video: requested, audio: receiveAudioRef.current });
        emitSignal(peerId, { type: 'media-state', camera: cameraEnabledRef.current });
        void configureVideoSender(peerId);
        void configureAudioSender(peerId);
      }
      if (!['failed', 'disconnected'].includes(pc.connectionState) || reconnectTimersRef.current.has(peerId)) return;
      const attempt = reconnectAttemptsRef.current.get(peerId) ?? 0;
      reconnectAttemptsRef.current.set(peerId, attempt + 1);
      const delay = pc.connectionState === 'failed' ? Math.min(500 * (2 ** attempt), 5000) : 2500;
      const timer = window.setTimeout(() => {
        reconnectTimersRef.current.delete(peerId);
        if (peersRef.current.get(peerId) !== pc || pc.connectionState === 'connected') return;
        pc.close(); peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId); makingOfferRef.current.delete(peerId);
        setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
        reconcilePeerRef.current(peerId);
      }, delay);
      reconnectTimersRef.current.set(peerId, timer);
    };
    peersRef.current.set(peerId, pc);
    const requested = fullVideoPeerIdRef.current === peerId ? 'full' : visibleVideoPeerIdsRef.current.includes(peerId) ? 'thumbnail' : 'off';
    emitSignal(peerId, { type: 'media-preferences', video: requested, audio: receiveAudioRef.current });
    emitSignal(peerId, { type: 'media-state', camera: cameraEnabledRef.current });
    return pc;
  }, [configureAudioSender, configureVideoSender, emitSignal]);

  const offerTo = useCallback(async (peerId: string) => {
    if (makingOfferRef.current.has(peerId)) return;
    makingOfferRef.current.add(peerId);
    try {
      const pc = createPeer(peerId);
      if (pc.signalingState !== 'stable') return;
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      emitSignal(peerId, { type: 'offer', sdp: offer });
    } catch {
      const pc = peersRef.current.get(peerId);
      if (pc && pc.signalingState !== 'closed') pc.close();
      peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId);
      window.setTimeout(() => reconcilePeerRef.current(peerId), 400);
    }
    finally { makingOfferRef.current.delete(peerId); }
  }, [createPeer, emitSignal]);

  const closePeer = useCallback((peerId: string, forgetPreferences = false) => {
    const retryTimer = reconnectTimersRef.current.get(peerId);
    if (retryTimer != null) window.clearTimeout(retryTimer);
    reconnectTimersRef.current.delete(peerId); reconnectAttemptsRef.current.delete(peerId);
    peersRef.current.get(peerId)?.close(); peersRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId); makingOfferRef.current.delete(peerId);
    if (forgetPreferences) { remoteVideoRequestsRef.current.delete(peerId); remoteAudioRequestsRef.current.delete(peerId); }
    setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
    setRemoteCameraEnabled((current) => { const next = { ...current }; delete next[peerId]; return next; });
  }, []);

  reconcilePeerRef.current = (peerId: string) => {
    if (!roomId || !peerSocketIdsRef.current.includes(peerId) || peersRef.current.has(peerId)) return;
    const video = fullVideoPeerIdRef.current === peerId ? 'full' : visibleVideoPeerIdsRef.current.includes(peerId) ? 'thumbnail' : 'off';
    const remoteWantsMedia = remoteAudioRequestsRef.current.has(peerId) || (remoteVideoRequestsRef.current.get(peerId) ?? 'off') !== 'off';
    if (!receiveAudioRef.current && video === 'off' && !remoteWantsMedia) return;
    emitSignal(peerId, { type: 'media-preferences', video, audio: receiveAudioRef.current });
    createPeer(peerId);
    if ((socketRef.current?.id ?? '').localeCompare(peerId) < 0) void offerTo(peerId);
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

  const handleSignal = useCallback(async (payload?: SignalPayload) => {
    if (!payload?.from || !payload.data) return;
    const { from, data } = payload;
    if (data.type === 'media-preferences') {
      remoteVideoRequestsRef.current.set(from, data.video);
      if (data.audio) remoteAudioRequestsRef.current.add(from); else remoteAudioRequestsRef.current.delete(from);
      const localWantsMedia = receiveAudioRef.current || fullVideoPeerIdRef.current === from || visibleVideoPeerIdsRef.current.includes(from);
      const remoteWantsMedia = data.audio || data.video !== 'off';
      if (!localWantsMedia && !remoteWantsMedia) {
        closePeer(from);
        return;
      }
      const hadPeer = peersRef.current.has(from);
      createPeer(from);
      if (!hadPeer && (socketRef.current?.id ?? '').localeCompare(from) < 0) void offerTo(from);
      void configureAudioSender(from);
      const track = localStreamRef.current?.getVideoTracks()[0];
      const wantsFull = Array.from(remoteVideoRequestsRef.current.values()).includes('full');
      if (track) void track.applyConstraints(wantsFull
        ? { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } }
        : { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 12, max: 15 } })
        .then(() => peersRef.current.forEach((_pc, peerId) => { void configureVideoSender(peerId); }))
        .catch(() => undefined);
      void configureVideoSender(from);
      return;
    }
    if (data.type === 'media-state') {
      setRemoteCameraEnabled((current) => ({ ...current, [from]: data.camera }));
      return;
    }
    try {
      const pc = createPeer(from);
      if (data.type === 'offer' && data.sdp) {
        const offerCollision = makingOfferRef.current.has(from) || pc.signalingState !== 'stable';
        const polite = (socketRef.current?.id ?? '').localeCompare(from) > 0;
        if (offerCollision && !polite) return;
        if (offerCollision) await pc.setLocalDescription({ type: 'rollback' });
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        for (const candidate of pendingCandidatesRef.current.get(from) ?? []) await pc.addIceCandidate(new RTCIceCandidate(candidate));
        pendingCandidatesRef.current.delete(from);
        const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
        emitSignal(from, { type: 'answer', sdp: answer }); return;
      }
      if (data.type === 'answer' && data.sdp) {
        if (pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        for (const candidate of pendingCandidatesRef.current.get(from) ?? []) await pc.addIceCandidate(new RTCIceCandidate(candidate));
        pendingCandidatesRef.current.delete(from); return;
      }
      if (data.type === 'candidate' && data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        else pendingCandidatesRef.current.set(from, [...(pendingCandidatesRef.current.get(from) ?? []), data.candidate]);
      }
    } catch {
      closePeer(from);
      window.setTimeout(() => reconcilePeerRef.current(from), 400);
    }
  }, [closePeer, configureAudioSender, configureVideoSender, createPeer, emitSignal, offerTo, socketRef]);

  const removePeer = useCallback((peerId: string) => {
    closePeer(peerId, true);
  }, [closePeer]);

  useEffect(() => {
    const visible = new Set(visibleVideoPeerIds);
    peerSocketIds.forEach((peerId) => {
      const video = fullVideoPeerId === peerId ? 'full' : visible.has(peerId) ? 'thumbnail' : 'off';
      emitSignal(peerId, { type: 'media-preferences', video, audio: receiveAudio });
      const remoteWantsMedia = remoteAudioRequestsRef.current.has(peerId) || (remoteVideoRequestsRef.current.get(peerId) ?? 'off') !== 'off';
      if (!receiveAudio && video === 'off' && !remoteWantsMedia) { closePeer(peerId); return; }
      if (!peersRef.current.has(peerId)) {
        createPeer(peerId);
        if ((socketRef.current?.id ?? '').localeCompare(peerId) < 0) void offerTo(peerId);
      }
    });
  }, [closePeer, createPeer, emitSignal, fullVideoPeerId, offerTo, peerSocketIds, receiveAudio, socketRef, visibleVideoPeerIds]);

  useEffect(() => {
    const socket = socketRef.current; if (!socket) return;
    socket.on('participant:signal', handleSignal);
    return () => { socket.off('participant:signal', handleSignal); };
  }, [handleSignal, roomId, socketRef]);

  useEffect(() => {
    if (!roomId) {
      reconnectTimersRef.current.forEach((timer) => window.clearTimeout(timer)); reconnectTimersRef.current.clear(); reconnectAttemptsRef.current.clear();
      peersRef.current.forEach((pc) => pc.close()); peersRef.current.clear(); makingOfferRef.current.clear(); remoteVideoRequestsRef.current.clear(); remoteAudioRequestsRef.current.clear(); pendingCandidatesRef.current.clear(); setRemoteStreams({}); setRemoteCameraEnabled({});
      localStreamRef.current?.getTracks().forEach((track) => track.stop()); localStreamRef.current = null; setLocalStream(null);
      setCameraEnabled(false); setMicrophoneEnabled(false);
      return;
    }
    Array.from(peersRef.current.keys()).forEach((peerId) => { if (!peerSocketIds.includes(peerId)) removePeer(peerId); });
  }, [peerSocketIds, removePeer, roomId]);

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
      if (!roomId || !microphonePermissionGranted || event.code !== 'KeyV' || event.repeat || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || microphoneEnabled) return;
      event.preventDefault(); setPushToTalkActive(true); void setMicrophone(true);
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.code !== 'KeyV' || !pushToTalkActive) return;
      event.preventDefault(); setPushToTalkActive(false); void setMicrophone(false);
    };
    window.addEventListener('keydown', onDown); window.addEventListener('keyup', onUp);
    return () => { window.removeEventListener('keydown', onDown); window.removeEventListener('keyup', onUp); };
  }, [microphoneEnabled, microphonePermissionGranted, pushToTalkActive, roomId, setMicrophone]);

  useEffect(() => () => {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    peersRef.current.forEach((pc) => pc.close());
    reconnectTimersRef.current.forEach((timer) => window.clearTimeout(timer));
  }, []);

  return { localStream, remoteStreams, remoteCameraEnabled, cameraEnabled, microphoneEnabled, microphonePermissionGranted, pushToTalkActive, setCamera, setMicrophone };
};
