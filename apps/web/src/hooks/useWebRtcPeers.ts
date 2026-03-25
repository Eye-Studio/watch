import { useCallback, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { SignalData } from '../types/watch';
import { webrtcLog } from '../utils/watch';

interface UseWebRtcPeersOptions {
  socketRef: React.RefObject<Socket | null> | { current: Socket | null };
  localStreamRef: React.RefObject<MediaStream | null> | { current: MediaStream | null };
}

export const useWebRtcPeers = ({
  socketRef,
  localStreamRef,
}: UseWebRtcPeersOptions) => {
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});

  const cleanupPeer = useCallback((peerSocketId: string) => {
    const pc = peersRef.current.get(peerSocketId);
    if (pc) {
      pc.close();
      peersRef.current.delete(peerSocketId);
    }

    setRemoteStreams((prev) => {
      const next = { ...prev };
      delete next[peerSocketId];
      return next;
    });
  }, []);

  const clearPeers = useCallback(() => {
    peersRef.current.forEach((pc) => pc.close());
    peersRef.current.clear();
    setRemoteStreams({});
  }, []);

  const emitSignal = useCallback((to: string, data: SignalData) => {
    socketRef.current?.emit('signal', { to, data });
  }, [socketRef]);

  const createPeerConnection = useCallback(
    (peerSocketId: string) => {
      const existing = peersRef.current.get(peerSocketId);
      if (existing) {
        webrtcLog('createPeerConnection: reuse existing PC for', peerSocketId);
        return existing;
      }

      webrtcLog('createPeerConnection: new PC for', peerSocketId);
      const pc = new RTCPeerConnection({
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:global.stun.twilio.com:3478' },
        ],
      });

      const localStream = localStreamRef.current;
      if (localStream) {
        const tracks = localStream.getTracks();
        webrtcLog('createPeerConnection: adding', tracks.length, 'tracks to PC for', peerSocketId);
        tracks.forEach((track) => pc.addTrack(track, localStream));
      } else {
        webrtcLog('createPeerConnection: no localStream! peer=', peerSocketId);
      }

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        webrtcLog('icecandidate: sending to', peerSocketId);
        emitSignal(peerSocketId, { type: 'candidate', candidate: event.candidate.toJSON() });
      };

      pc.ontrack = (event) => {
        const [stream] = event.streams;
        webrtcLog('ontrack: from', peerSocketId, 'streams=', event.streams?.length, 'stream=', !!stream);
        if (!stream) return;
        setRemoteStreams((prev) => ({ ...prev, [peerSocketId]: stream }));
      };

      pc.onconnectionstatechange = () => {
        webrtcLog('connectionState:', peerSocketId, pc.connectionState);
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
          cleanupPeer(peerSocketId);
        }
      };

      pc.oniceconnectionstatechange = () => {
        webrtcLog('iceConnectionState:', peerSocketId, pc.iceConnectionState);
      };

      peersRef.current.set(peerSocketId, pc);
      return pc;
    },
    [cleanupPeer, emitSignal, localStreamRef],
  );

  const createOfferToPeer = useCallback(
    async (peerSocketId: string) => {
      webrtcLog('createOfferToPeer: to', peerSocketId);
      const pc = createPeerConnection(peerSocketId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      webrtcLog('createOfferToPeer: offer sent to', peerSocketId);
      emitSignal(peerSocketId, { type: 'offer', sdp: offer });
    },
    [createPeerConnection, emitSignal],
  );

  return {
    peersRef,
    remoteStreams,
    cleanupPeer,
    clearPeers,
    emitSignal,
    createPeerConnection,
    createOfferToPeer,
  };
};
