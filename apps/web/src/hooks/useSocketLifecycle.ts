import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { runtimeBasePath } from '../runtimeBase';
import type {
  JoinedRoomPayload,
  MediaControlRequestedPayload,
  MediaStateChangedPayload,
  RoomCreatedPayload,
  RoomMember,
  RoomUserJoinedPayload,
  RoomUserLeftPayload,
  RoomMembersChangedPayload,
  RoomQueueChangedPayload,
  RoomQueueItem,
  RoomSourceProjection,
  SignalPayload,
  SourceType,
  WaiterRegisteredPayload,
} from '../types/watch';
import {
  isSamePreparedUrlSource,
  resolvePreparedPlaybackDescriptor,
  type PreparedPlaybackDescriptor,
} from '../media/preparedPlayback';

interface UseSocketLifecycleOptions {
  enabled: boolean;
  socketRef: React.RefObject<Socket | null> | { current: Socket | null };
  socketReadyRef: React.RefObject<boolean> | { current: boolean };
  peersRef: React.RefObject<Map<string, RTCPeerConnection>> | { current: Map<string, RTCPeerConnection> };
  localStreamRef: React.RefObject<MediaStream | null> | { current: MediaStream | null };
  sourceTypeRef: React.RefObject<SourceType | null> | { current: SourceType | null };
  sourceMediaUrlRef: React.RefObject<string | null> | { current: string | null };
  preparedPlaybackRef: React.RefObject<PreparedPlaybackDescriptor | null> | { current: PreparedPlaybackDescriptor | null };
  sourcePublisherSocketIdRef: React.RefObject<string | null> | { current: string | null };
  roomIdRef: React.RefObject<string | null> | { current: string | null };
  roomPeerStartupRef: { current: { roomId: string; seed: boolean } | null };
  isPlaybackPausedRef: React.RefObject<boolean> | { current: boolean };
  pendingUrlAutoplayRef: React.RefObject<boolean> | { current: boolean };
  localVideoRef: React.RefObject<HTMLVideoElement | null>;
  deviceId: string;
  deviceType: string;
  initialUserName: string;
  userName: string;
  createOfferToPeer: (socketId: string) => Promise<void>;
  createPeerConnection: (socketId: string) => RTCPeerConnection;
  emitSignal: (to: string, data: SignalPayload['data']) => void;
  cleanupPeer: (socketId: string) => void;
  stopLocalStream: () => void;
  stopScanner: () => void;
  resetRoomState: () => void;
  replaceBrowserUrl: (nextPath: string) => void;
  replaceBrowserUrlFromInviteLink: (inviteLink: string) => void;
  getInviteTokenFromUrl: () => string;
  getJoinMediaUrlFromUrl: () => string | null;
  openJoinMediaUrl: (mediaUrl: string) => void;
  joinByInviteToken: (token: string) => void;
  registerWaiterIfNeeded: () => void;
  enterWaiterMode: () => void;
  applyPlaybackSnapshot: (playback?: {
    positionMs?: number;
    paused?: boolean;
    anchorStartedAtMs?: number | null;
    anchorPositionMs?: number | null;
  }, exactUrlSeek?: boolean) => void;
  applyPlaybackToUrlVideo: (positionMs: number, paused: boolean, exactSeek?: boolean) => void;
  updatePlaybackDuration: (durationMs?: number | null, preserveOnZero?: boolean) => void;
  setStatus: (value: string) => void;
  setErrorText: (value: string | null) => void;
  setWaiterLink: (value: string | null) => void;
  setRoomId: (value: string | null) => void;
  setRoomInviteLink: (value: string | null) => void;
  setRoomPersistent: (value: boolean) => void;
  setRoomOwner: (value: { shareId: string; displayName: string | null; avatarUrl?: string | null } | null) => void;
  setRoomMemberSocketIds: React.Dispatch<React.SetStateAction<string[]>>;
  setRoomMembers: React.Dispatch<React.SetStateAction<RoomMember[]>>;
  setRoomQueue: React.Dispatch<React.SetStateAction<RoomQueueItem[]>>;
  setCurrentQueueItemId: (value: string | null) => void;
  setSourceType: (value: SourceType | null) => void;
  setSourceMediaUrl: (value: string | null) => void;
  setPreparedPlayback: (value: PreparedPlaybackDescriptor | null) => void;
  setSourcePublisherSocketId: (value: string | null) => void;
  setPlaybackDurationMs: (value: number) => void;
  setUrlAutoplayOnMount: (value: boolean) => void;
  webrtcLog: (...args: unknown[]) => void;
  onRoomsChanged: () => void;
}

export const useSocketLifecycle = ({
  enabled,
  socketRef,
  socketReadyRef,
  peersRef,
  localStreamRef,
  sourceTypeRef,
  sourceMediaUrlRef,
  preparedPlaybackRef,
  sourcePublisherSocketIdRef,
  roomIdRef,
  roomPeerStartupRef,
  isPlaybackPausedRef,
  pendingUrlAutoplayRef,
  localVideoRef,
  deviceId,
  deviceType,
  initialUserName,
  userName,
  createOfferToPeer,
  createPeerConnection,
  emitSignal,
  cleanupPeer,
  stopLocalStream,
  stopScanner,
  resetRoomState,
  replaceBrowserUrl,
  replaceBrowserUrlFromInviteLink,
  getInviteTokenFromUrl,
  getJoinMediaUrlFromUrl,
  openJoinMediaUrl,
  joinByInviteToken,
  registerWaiterIfNeeded,
  enterWaiterMode,
  applyPlaybackSnapshot,
  applyPlaybackToUrlVideo,
  updatePlaybackDuration,
  setStatus,
  setErrorText,
  setWaiterLink,
  setRoomId,
  setRoomInviteLink,
  setRoomPersistent,
  setRoomOwner,
  setRoomMemberSocketIds,
  setRoomMembers,
  setRoomQueue,
  setCurrentQueueItemId,
  onRoomsChanged,
  setSourceType,
  setSourceMediaUrl,
  setPreparedPlayback,
  setSourcePublisherSocketId,
  setPlaybackDurationMs,
  setUrlAutoplayOnMount,
  webrtcLog,
}: UseSocketLifecycleOptions) => {
  const applyAuthorizedRoomSource = (source: RoomSourceProjection) => {
    setSourceType(source.sourceType);
    setSourceMediaUrl(source.mediaUrl ?? null);
    // Atomic with canonical identity: legacy absence / invalid pairs clear any prior descriptor.
    setPreparedPlayback(
      source.sourceType === 'url'
        ? resolvePreparedPlaybackDescriptor(source, window.location.origin)
        : null,
    );
    setSourcePublisherSocketId(source.publisherSocketId ?? null);
  };

  const onRoomsChangedRef = useRef(onRoomsChanged);

  useEffect(() => {
    onRoomsChangedRef.current = onRoomsChanged;
  }, [onRoomsChanged]);

  useEffect(() => {
    if (!enabled) {
      return () => undefined;
    }
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? window.location.origin, {
      transports: ['websocket'],
      autoConnect: false,
      path: `${runtimeBasePath}socket.io`,
    });
    socketRef.current = socket;

    let disposed = false;
    let socketTicket: string | undefined;
    const connectWithResolvedAuthorization = async () => {
      while (!disposed) {
        try {
          const meResponse = await fetch('/api/me', { credentials: 'include' });
          if (meResponse.status === 401) {
            socketTicket = undefined;
            socket.auth = {};
            socket.connect();
            return;
          }
          if (!meResponse.ok) throw new Error(`Unable to resolve session: ${meResponse.status}`);
          const ticketResponse = await fetch('/api/socket-ticket', {
            method: 'POST',
            credentials: 'include',
          });
          if (!ticketResponse.ok) throw new Error(`Unable to issue socket ticket: ${ticketResponse.status}`);
          socketTicket = (await ticketResponse.json() as { ticket?: string }).ticket;
          if (!socketTicket) throw new Error('Socket ticket is empty');
          if (disposed) return;
          socket.auth = { token: socketTicket };
          socket.connect();
          return;
        } catch {
          await new Promise((resolve) => window.setTimeout(resolve, 750));
        }
      }
    };
    void connectWithResolvedAuthorization();

    socket.on('connect', () => {
      socketReadyRef.current = false;
      setStatus('Connected');
      setErrorText(null);

      socket.emit('device:register', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
        authToken: socketTicket,
      });
    });

    socket.on('disconnect', () => {
      socketReadyRef.current = false;
      setStatus('Disconnected');
    });

    socket.on('device:registered', () => {
      socketReadyRef.current = true;
      const inviteToken = getInviteTokenFromUrl();
      if (inviteToken) {
        joinByInviteToken(inviteToken);
        return;
      }
      if (roomIdRef.current) {
        setRoomMemberSocketIds([]);
        setRoomMembers([]);
        setErrorText('Не удалось восстановить комнату: ссылка приглашения потеряна');
        return;
      }

      const joinMediaUrl = getJoinMediaUrlFromUrl();
      if (joinMediaUrl) {
        replaceBrowserUrl('/join');
        openJoinMediaUrl(joinMediaUrl);
        return;
      }

      registerWaiterIfNeeded();
    });

    socket.on('waiter:registered', (payload?: WaiterRegisteredPayload) => {
      if (!payload?.claimLink) return;
      setWaiterLink(payload.claimLink);
      setStatus('Waiter link is ready');
    });

    socket.on('rooms:changed', () => onRoomsChangedRef.current());

    socket.on('device:session_revoked', () => {
      void fetch('/api/logout', { method: 'POST', credentials: 'include' })
        .finally(() => window.location.reload());
    });

    socket.on('room:created', (payload?: RoomCreatedPayload) => {
      if (!payload?.roomId || !payload.inviteLink) return;
      roomPeerStartupRef.current = { roomId: payload.roomId, seed: true };
      setRoomId(payload.roomId);
      setRoomInviteLink(payload.inviteLink);
      setRoomPersistent(false);
      setWaiterLink(null);
      setStatus('Room created');
      replaceBrowserUrlFromInviteLink(payload.inviteLink);
    });

    socket.on('room:joined', async (payload?: JoinedRoomPayload) => {
      if (!payload?.room?.roomId || !payload.room.source || !Array.isArray(payload.room.members)) return;
      if (payload.room.source.sourceType === 'url') {
        stopLocalStream();
      }
      const preserveLocalUrlStartupAutoplay =
        pendingUrlAutoplayRef.current &&
        sourceTypeRef.current === 'url' &&
        sourceMediaUrlRef.current != null &&
        isSamePreparedUrlSource(
          sourceMediaUrlRef.current,
          preparedPlaybackRef.current,
          payload.room.source,
          window.location.origin,
        ) &&
        isPlaybackPausedRef.current === false;
      pendingUrlAutoplayRef.current =
        preserveLocalUrlStartupAutoplay || Boolean(
          payload.room.source.sourceType === 'url' &&
          payload.room.source.mediaUrl &&
          payload.room.playback &&
          payload.room.playback.paused === false,
        );
      if (!preserveLocalUrlStartupAutoplay) {
        setUrlAutoplayOnMount(false);
      }
            if (roomPeerStartupRef.current?.roomId !== payload.room.roomId) {
        roomPeerStartupRef.current = {
          roomId: payload.room.roomId,
          seed: payload.room.members[0]?.socketId === socket.id || payload.room.members.length === 0,
        };
      }
      roomIdRef.current = payload.room.roomId;
      setRoomId(payload.room.roomId);
      setRoomInviteLink(payload.inviteLink ?? null);
      setRoomPersistent(Boolean(payload.room.persistent));
      setRoomOwner(payload.room.owner ?? null);
      setRoomMemberSocketIds(payload.room.members.map((member) => member.socketId).filter((id) => id !== socket.id));
      setRoomMembers(payload.room.members);
      setRoomQueue(payload.room.queue ?? []);
      setCurrentQueueItemId(payload.room.currentQueueItemId ?? null);
      console.info('[Conference]', 'members:joined-snapshot', { local: socket.id, roomId: payload.room.roomId, peers: payload.room.members.map((member) => member.socketId).filter((id) => id !== socket.id) });
      socket.emit('room:members_request');
      applyAuthorizedRoomSource(payload.room.source);
      if (payload.room.source.sourceType === 'webrtc_camera') {
        setPlaybackDurationMs(0);
      } else {
        updatePlaybackDuration(payload.room.source.durationMs, true);
      }
      applyPlaybackSnapshot(payload.room.playback);
      setWaiterLink(null);
      setStatus('Joined room');
      if (payload.inviteLink) {
        replaceBrowserUrlFromInviteLink(payload.inviteLink);
      }
      const peers = payload.room.members.filter((member) => member.socketId !== socket.id);
      webrtcLog('room:joined: peers=', peers.length, 'localStream=', !!localStreamRef.current, 'peers=', peers.map((p) => p.socketId));
      if (localStreamRef.current) {
        for (const peer of peers) {
          await createOfferToPeer(peer.socketId);
        }
      } else {
        webrtcLog('room:joined: no localStream, waiting for room:user_joined or media from publisher');
      }
    });

    socket.on('room:left', () => {
      setRoomMemberSocketIds([]);
      setRoomMembers([]);
      setRoomQueue([]);
      setCurrentQueueItemId(null);
      stopLocalStream();
      resetRoomState();
      replaceBrowserUrl('/join');
      enterWaiterMode();
      setStatus('Left room');
    });

    socket.on('room:owner_changed', (payload?: { owner?: { shareId: string; displayName: string | null; avatarUrl?: string | null } | null }) => {
      setRoomOwner(payload?.owner ?? null);
    });

    socket.on('room:closed', () => {
      setRoomMemberSocketIds([]);
      setRoomMembers([]);
      setRoomQueue([]);
      setCurrentQueueItemId(null);
      stopLocalStream();
      resetRoomState();
      replaceBrowserUrl('/join');
      enterWaiterMode();
      setStatus('Room closed');
    });

    socket.on('room:kicked', () => {
      setRoomMemberSocketIds([]);
      setRoomMembers([]);
      setRoomQueue([]);
      setCurrentQueueItemId(null);
      stopLocalStream();
      resetRoomState();
      replaceBrowserUrl('/join');
      enterWaiterMode();
      setStatus('Вас исключили из комнаты');
    });

    socket.on('room:user_joined', async (payload?: RoomUserJoinedPayload) => {
      if (!payload?.deviceId || !payload.socketId) return;
      if (payload.socketId === socket.id) return;
      setRoomMemberSocketIds((current) => current.includes(payload.socketId) ? current : [...current, payload.socketId]);
      setRoomMembers((current) => current.some((member) => member.socketId === payload.socketId) ? current : [...current, payload]);
      console.info('[Conference]', 'members:user-joined', { local: socket.id, roomId: payload.roomId, peerId: payload.socketId });
      webrtcLog('room:user_joined:', payload.socketId, 'localStream=', !!localStreamRef.current);
      if (!localStreamRef.current) return;
      await createOfferToPeer(payload.socketId);
    });

    socket.on('room:members_changed', (payload?: RoomMembersChangedPayload) => {
      if (!payload?.roomId || payload.roomId !== roomIdRef.current || !Array.isArray(payload.members)) return;
      const peers = payload.members.map((member) => member.socketId).filter((id) => id !== socket.id);
      setRoomMembers(payload.members);
      setRoomMemberSocketIds((current) => {
        if (current.length === peers.length && current.every((id, index) => id === peers[index])) return current;
        console.info('[Conference]', 'members:changed', { local: socket.id, roomId: payload.roomId, peers });
        return peers;
      });
    });

    socket.on('room:queue_changed', (payload?: RoomQueueChangedPayload) => {
      if (!payload?.roomId || payload.roomId !== roomIdRef.current) return;
      setRoomQueue(payload.queue ?? []);
      setCurrentQueueItemId(payload.currentQueueItemId ?? null);
    });

    const membersSyncTimer = window.setInterval(() => {
      if (roomIdRef.current) socket.emit('room:members_request');
    }, 15000);

    socket.on('room:user_left', (payload?: RoomUserLeftPayload) => {
      if (!payload?.socketId) return;
      console.info('[Conference]', 'members:user-left', { local: socket.id, roomId: payload.roomId, peerId: payload.socketId });
      setRoomMemberSocketIds((current) => current.filter((id) => id !== payload.socketId));
      setRoomMembers((current) => current.filter((member) => member.socketId !== payload.socketId));
      cleanupPeer(payload.socketId);
    });

    socket.on(
      'media:control_requested',
      async (payload?: MediaControlRequestedPayload) => {
        if (!payload?.roomId) return;
        if (payload.roomId !== roomIdRef.current) return;
        if (sourceTypeRef.current !== 'webrtc_file') return;
        const currentSocketId = socket.id;
        const publisherSocketId = sourcePublisherSocketIdRef.current;
        if (!publisherSocketId || publisherSocketId !== currentSocketId) {
          return;
        }
        const video = localVideoRef.current;
        if (!video) return;
        if (payload.action === 'seek') {
          const nextSec = Math.max(0, payload.positionMs / 1000);
          try {
            video.currentTime = nextSec;
          } catch {
            // Ignore seek errors while metadata is not ready.
          }
        }

        if (payload.action === 'pause') {
          video.pause();
        } else if (payload.action === 'play') {
          await video.play().catch(() => undefined);
        }

        const activeRoomId = roomIdRef.current;
        if (!activeRoomId) return;
        const nextPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
        socket.emit('sync:state', {
          roomId: activeRoomId,
          paused: video.paused,
          positionMs: nextPositionMs,
        });
      },
    );

    socket.on('signal', async (payload?: SignalPayload) => {
      if (!payload?.from || !payload.data) return;
      const { from, data } = payload;
      webrtcLog('signal received:', data.type, 'from', from);

      const pc = createPeerConnection(from);

      if (data.type === 'offer' && data.sdp) {
        webrtcLog('signal: setting remote desc (offer) from', from);
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        webrtcLog('signal: answer sent to', from);
        emitSignal(from, { type: 'answer', sdp: answer });
        return;
      }

      if (data.type === 'answer' && data.sdp) {
        webrtcLog('signal: setting remote desc (answer) from', from);
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        return;
      }

      if (data.type === 'candidate' && data.candidate) {
        webrtcLog('signal: adding ICE candidate from', from);
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      }
    });

    socket.on('media:state_changed', (payload?: MediaStateChangedPayload) => {
      if (!payload?.source || !payload.playback || payload.roomId !== roomIdRef.current) return;
      const sameUrlSource = sourceTypeRef.current === 'url' &&
        isSamePreparedUrlSource(
          sourceMediaUrlRef.current,
          preparedPlaybackRef.current,
          payload.source,
          window.location.origin,
        );
      if (payload.source.sourceType === 'url') {
        stopLocalStream();
      }
      const preserveLocalUrlStartupAutoplay =
        pendingUrlAutoplayRef.current &&
        sourceTypeRef.current === 'url' &&
        sourceMediaUrlRef.current != null &&
        sameUrlSource &&
        isPlaybackPausedRef.current === false;
      pendingUrlAutoplayRef.current =
        preserveLocalUrlStartupAutoplay || Boolean(
          payload.source.sourceType === 'url' &&
          payload.source.mediaUrl &&
          payload.playback.paused === false,
        );
      if (!preserveLocalUrlStartupAutoplay) {
        setUrlAutoplayOnMount(false);
      }
      applyAuthorizedRoomSource(payload.source);
      if (payload.source.sourceType === 'webrtc_camera') {
        setPlaybackDurationMs(0);
      } else {
        updatePlaybackDuration(payload.source.durationMs, true);
      }
      const exactUrlSeek = payload.source.sourceType === 'url' && payload.action === 'seek';
      applyPlaybackSnapshot(payload.playback, exactUrlSeek);

      // Same canonical + prepared snapshot: seek/play in place. Revision/path change remounts via load effect.
      if (payload.source.sourceType === 'url' && payload.source.mediaUrl && sameUrlSource) {
        applyPlaybackToUrlVideo(payload.playback.positionMs, payload.playback.paused, exactUrlSeek);
      }

      if (payload.source.sourceType === 'webrtc_file' && localVideoRef.current) {
        const currentSocketId = socket.id;
        if (!payload.source.publisherSocketId || payload.source.publisherSocketId !== currentSocketId) {
          return;
        }
        try {
          localVideoRef.current.currentTime = Math.max(0, payload.playback.positionMs / 1000);
        } catch {
          // Ignore seek errors.
        }
        if (payload.playback.paused) {
          localVideoRef.current.pause();
        } else {
          void localVideoRef.current.play().catch(() => undefined);
        }
      }
    });

    socket.on('error', (payload: { code?: string; message?: string }) => {
      const message = payload?.message ?? 'Unknown error';
      const code = payload?.code ?? 'ERROR';
      if (code === 'ROOM_NOT_FOUND' || code === 'INVITE_EXPIRED') {
        stopLocalStream();
        resetRoomState();
        replaceBrowserUrl('/join');
        enterWaiterMode();
        setStatus('Room not found');
      }
      setErrorText(`${code}: ${message}`);
    });

    const peers = peersRef.current;

    return () => {
      disposed = true;
      window.clearInterval(membersSyncTimer);
      socket.disconnect();
      socketRef.current = null;
      socketReadyRef.current = false;
      peers.forEach((pc) => pc.close());
      peers.clear();
      stopLocalStream();
      stopScanner();
    };
  // Keep socket lifecycle stable for the entire component lifetime.
  // Recreating this effect on state updates can stop active local streams.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
};
