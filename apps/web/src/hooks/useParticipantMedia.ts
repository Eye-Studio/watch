import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { SignalData } from '../types/watch';

type ConferenceSignal = SignalData | { type: 'media-preferences'; video: boolean };
type SignalPayload = { from: string; data: ConferenceSignal };

const iceServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

export const useParticipantMedia = ({ socketRef, roomId, peerSocketIds, visibleVideoPeerIds, onError }: {
  socketRef: React.RefObject<Socket | null> | { current: Socket | null };
  roomId: string | null;
  peerSocketIds: string[];
  visibleVideoPeerIds: string[];
  onError: (message: string | null) => void;
}) => {
  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef(new Map<string, RTCPeerConnection>());
  const pendingCandidatesRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const remoteVideoRequestsRef = useRef(new Set<string>());
  const visibleVideoPeerIdsRef = useRef(visibleVideoPeerIds);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [microphonePermissionGranted, setMicrophonePermissionGranted] = useState(false);
  const [pushToTalkActive, setPushToTalkActive] = useState(false);

  const emitSignal = useCallback((to: string, data: ConferenceSignal) => {
    socketRef.current?.emit('participant:signal', { to, data });
  }, [socketRef]);

  const replaceOutgoingTrack = useCallback((peerId: string, kind: 'audio' | 'video', track: MediaStreamTrack | null) => {
    const pc = peersRef.current.get(peerId);
    const sender = pc?.getTransceivers().find((item) => item.receiver.track.kind === kind)?.sender;
    if (sender) void sender.replaceTrack(track);
  }, []);

  const createPeer = useCallback((peerId: string) => {
    const existing = peersRef.current.get(peerId);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers });
    const video = pc.addTransceiver('video', { direction: 'sendrecv' });
    const audio = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const stream = localStreamRef.current;
    void audio.sender.replaceTrack(stream?.getAudioTracks()[0] ?? null);
    void video.sender.replaceTrack(remoteVideoRequestsRef.current.has(peerId) ? stream?.getVideoTracks()[0] ?? null : null);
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
      if (!['failed', 'closed'].includes(pc.connectionState)) return;
      pc.close(); peersRef.current.delete(peerId);
      setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
    };
    peersRef.current.set(peerId, pc);
    emitSignal(peerId, { type: 'media-preferences', video: visibleVideoPeerIdsRef.current.includes(peerId) });
    return pc;
  }, [emitSignal]);

  const offerTo = useCallback(async (peerId: string) => {
    try {
      const pc = createPeer(peerId);
      if (pc.signalingState !== 'stable') return;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      emitSignal(peerId, { type: 'offer', sdp: offer });
    } catch { onError('Не удалось установить медиасвязь с участником'); }
  }, [createPeer, emitSignal, onError]);

  const ensureTrack = useCallback(async (kind: 'audio' | 'video') => {
    const existing = localStreamRef.current?.getTracks().find((track) => track.kind === kind && track.readyState === 'live');
    if (existing) return existing;
    try {
      const captured = await navigator.mediaDevices.getUserMedia(kind === 'video' ? { video: true } : { audio: true });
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
    track.enabled = enabled; setCameraEnabled(enabled);
    peersRef.current.forEach((_pc, peerId) => replaceOutgoingTrack(peerId, 'video', enabled && remoteVideoRequestsRef.current.has(peerId) ? track : null));
  }, [ensureTrack, replaceOutgoingTrack]);

  const setMicrophone = useCallback(async (enabled: boolean) => {
    const track = await ensureTrack('audio'); if (!track) return;
    track.enabled = enabled; setMicrophoneEnabled(enabled);
    peersRef.current.forEach((_pc, peerId) => replaceOutgoingTrack(peerId, 'audio', track));
  }, [ensureTrack, replaceOutgoingTrack]);

  const handleSignal = useCallback(async (payload?: SignalPayload) => {
    if (!payload?.from || !payload.data) return;
    const { from, data } = payload;
    if (data.type === 'media-preferences') {
      if (data.video) remoteVideoRequestsRef.current.add(from); else remoteVideoRequestsRef.current.delete(from);
      const videoTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
      replaceOutgoingTrack(from, 'video', data.video && cameraEnabled ? videoTrack : null);
      return;
    }
    try {
      const pc = createPeer(from);
      if (data.type === 'offer' && data.sdp) {
        if (pc.signalingState !== 'stable') await pc.setLocalDescription({ type: 'rollback' });
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        for (const candidate of pendingCandidatesRef.current.get(from) ?? []) await pc.addIceCandidate(new RTCIceCandidate(candidate));
        pendingCandidatesRef.current.delete(from);
        const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
        emitSignal(from, { type: 'answer', sdp: answer }); return;
      }
      if (data.type === 'answer' && data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        for (const candidate of pendingCandidatesRef.current.get(from) ?? []) await pc.addIceCandidate(new RTCIceCandidate(candidate));
        pendingCandidatesRef.current.delete(from); return;
      }
      if (data.type === 'candidate' && data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        else pendingCandidatesRef.current.set(from, [...(pendingCandidatesRef.current.get(from) ?? []), data.candidate]);
      }
    } catch { onError('Ошибка медиасвязи с участником'); }
  }, [cameraEnabled, createPeer, emitSignal, onError, replaceOutgoingTrack]);

  const removePeer = useCallback((peerId: string) => {
    peersRef.current.get(peerId)?.close(); peersRef.current.delete(peerId); remoteVideoRequestsRef.current.delete(peerId); pendingCandidatesRef.current.delete(peerId);
    setRemoteStreams((current) => { const next = { ...current }; delete next[peerId]; return next; });
  }, []);

  useEffect(() => {
    visibleVideoPeerIdsRef.current = visibleVideoPeerIds;
    const visible = new Set(visibleVideoPeerIds);
    peerSocketIds.forEach((peerId) => emitSignal(peerId, { type: 'media-preferences', video: visible.has(peerId) }));
  }, [emitSignal, peerSocketIds, visibleVideoPeerIds]);

  useEffect(() => {
    const socket = socketRef.current; if (!socket) return;
    socket.on('participant:signal', handleSignal);
    return () => { socket.off('participant:signal', handleSignal); };
  }, [handleSignal, roomId, socketRef]);

  useEffect(() => {
    if (!roomId) {
      peersRef.current.forEach((pc) => pc.close()); peersRef.current.clear(); remoteVideoRequestsRef.current.clear(); pendingCandidatesRef.current.clear(); setRemoteStreams({});
      localStreamRef.current?.getTracks().forEach((track) => track.stop()); localStreamRef.current = null; setLocalStream(null);
      setCameraEnabled(false); setMicrophoneEnabled(false);
      return;
    }
    peerSocketIds.forEach((peerId) => {
      createPeer(peerId);
      if ((socketRef.current?.id ?? '').localeCompare(peerId) < 0) void offerTo(peerId);
    });
    Array.from(peersRef.current.keys()).forEach((peerId) => { if (!peerSocketIds.includes(peerId)) removePeer(peerId); });
  }, [createPeer, offerTo, peerSocketIds, removePeer, roomId, socketRef]);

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

  useEffect(() => () => { localStreamRef.current?.getTracks().forEach((track) => track.stop()); peersRef.current.forEach((pc) => pc.close()); }, []);

  return { localStream, remoteStreams, cameraEnabled, microphoneEnabled, microphonePermissionGranted, pushToTalkActive, setCamera, setMicrophone };
};
