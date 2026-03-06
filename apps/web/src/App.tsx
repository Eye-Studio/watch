import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';

type DeviceType = 'phone' | 'tv';
type SourceType = 'url' | 'webrtc_file' | 'webrtc_camera';

interface RoomMember {
  deviceId: string;
  socketId: string;
  deviceType: DeviceType;
  userName?: string;
}

interface JoinedRoomPayload {
  room: {
    roomId: string;
    source: {
      sourceType: SourceType;
      mediaUrl?: string;
    };
    playback?: {
      positionMs: number;
      paused: boolean;
    };
    members: RoomMember[];
  };
}

interface RoomCreatedPayload {
  roomId: string;
  inviteToken: string;
  inviteLink: string;
}

interface WaiterRegisteredPayload {
  waiterToken: string;
  claimLink: string;
}

interface RoomUserJoinedPayload {
  roomId: string;
  deviceId: string;
  socketId: string;
  deviceType: DeviceType;
  userName?: string;
}

interface RoomUserLeftPayload {
  roomId: string;
  deviceId: string;
  socketId: string;
}

interface SignalData {
  type: 'offer' | 'answer' | 'candidate';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface SignalPayload {
  from: string;
  data: SignalData;
}

interface MediaStateChangedPayload {
  roomId: string;
  source: {
    sourceType: SourceType;
    mediaUrl?: string;
  };
  playback: {
    positionMs: number;
    paused: boolean;
  };
}

interface StreamableVideoElement extends HTMLVideoElement {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
}

interface BarcodeDetectionResult {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(input: HTMLVideoElement): Promise<BarcodeDetectionResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

const getBarcodeDetectorCtor = (): BarcodeDetectorConstructor | null => {
  const detector = (
    globalThis as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }
  ).BarcodeDetector;
  return detector ?? null;
};

const getDeviceId = () => {
  const key = 'watch.deviceId';
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const created = `dev-${crypto.randomUUID()}`;
  localStorage.setItem(key, created);
  return created;
};

const guessDeviceType = (): DeviceType => {
  const ua = navigator.userAgent.toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(ua);
  return isMobile ? 'phone' : 'tv';
};

const RemoteVideo: React.FC<{ stream: MediaStream; label: string; muted: boolean; compact: boolean }> = ({
  stream,
  label,
  muted,
  compact,
}) => {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    ref.current.srcObject = stream;
  }, [stream]);

  return (
    <div style={{ border: '1px solid #ccc', borderRadius: 8, padding: 8 }}>
      <div style={{ marginBottom: 8, fontSize: 12, color: '#666' }}>{label}</div>
      <video
        ref={ref}
        playsInline
        autoPlay
        controls
        muted={muted}
        style={{ width: '100%', maxHeight: compact ? 180 : 240, background: '#000' }}
      />
    </div>
  );
};

const App: React.FC = () => {
  const socketRef = useRef<Socket | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const urlVideoRef = useRef<HTMLVideoElement | null>(null);
  const scannerVideoRef = useRef<HTMLVideoElement | null>(null);
  const scannerStreamRef = useRef<MediaStream | null>(null);
  const scannerTimerRef = useRef<number | null>(null);
  const scannerControlsRef = useRef<{ stop: () => void } | null>(null);

  const deviceId = useMemo(() => getDeviceId(), []);
  const deviceType = useMemo(() => guessDeviceType(), []);
  const isMobileClient = deviceType === 'phone';
  const initialUserName = useMemo(() => `${deviceType}-${deviceId.slice(-4)}`, [deviceId, deviceType]);

  const inviteTokenFromUrl = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('token') ?? params.get('inviteToken') ?? '').trim();
  }, []);

  const [connected, setConnected] = useState(false);
  const [userName, setUserName] = useState(initialUserName);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [roomInviteLink, setRoomInviteLink] = useState<string | null>(null);
  const [waiterLink, setWaiterLink] = useState<string | null>(null);
  const [urlToPlay, setUrlToPlay] = useState('');
  const [sourceType, setSourceType] = useState<SourceType | null>(null);
  const [sourceMediaUrl, setSourceMediaUrl] = useState<string | null>(null);
  const [status, setStatus] = useState('Idle');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [joinTokenInput, setJoinTokenInput] = useState('');
  const [claimTokenInput, setClaimTokenInput] = useState('');
  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [isPlaybackPaused, setIsPlaybackPaused] = useState(true);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [scannerActive, setScannerActive] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const [scannerMode, setScannerMode] = useState<'join' | 'claim'>('join');
  const [scannerLoading, setScannerLoading] = useState(false);

  const qrLink = roomInviteLink ?? waiterLink;
  const qrImageSrc = qrLink ? `/qr?url=${encodeURIComponent(qrLink)}&size=480` : null;
  const canTransport = sourceType !== null && sourceType !== 'webrtc_camera';

  const applyPlaybackToUrlVideo = useCallback((positionMs: number, paused: boolean) => {
    const video = urlVideoRef.current;
    if (!video) return;
    try {
      video.currentTime = Math.max(0, positionMs / 1000);
    } catch {
      // Ignore seek errors while metadata is not ready.
    }
    if (paused) {
      video.pause();
    } else {
      void video.play().catch(() => undefined);
    }
  }, []);

  const stopLocalStream = useCallback(() => {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
      localVideoRef.current.removeAttribute('src');
      localVideoRef.current.load();
    }
  }, []);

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

  const emitSignal = useCallback((to: string, data: SignalData) => {
    socketRef.current?.emit('signal', { to, data });
  }, []);

  const createPeerConnection = useCallback(
    (peerSocketId: string) => {
      const existing = peersRef.current.get(peerSocketId);
      if (existing) return existing;

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      });

      const localStream = localStreamRef.current;
      if (localStream) {
        localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
      }

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        emitSignal(peerSocketId, { type: 'candidate', candidate: event.candidate.toJSON() });
      };

      pc.ontrack = (event) => {
        const [stream] = event.streams;
        if (!stream) return;
        setRemoteStreams((prev) => ({ ...prev, [peerSocketId]: stream }));
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
          cleanupPeer(peerSocketId);
        }
      };

      peersRef.current.set(peerSocketId, pc);
      return pc;
    },
    [cleanupPeer, emitSignal],
  );

  const createOfferToPeer = useCallback(
    async (peerSocketId: string) => {
      const pc = createPeerConnection(peerSocketId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      emitSignal(peerSocketId, { type: 'offer', sdp: offer });
    },
    [createPeerConnection, emitSignal],
  );

  const registerWaiterIfNeeded = useCallback(() => {
    if (roomId) return;
    if (localStreamRef.current) return;
    if (inviteTokenFromUrl) return;

    socketRef.current?.emit('waiter:register', {
      deviceId,
      deviceType,
    });
    setStatus('Waiter mode');
  }, [deviceId, deviceType, inviteTokenFromUrl, roomId]);

  const joinByInviteToken = useCallback(
    (token: string) => {
      if (!token.trim()) return;
      socketRef.current?.emit('room:join', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
        inviteToken: token.trim(),
      });
      setStatus('Joining room by invite token...');
    },
    [deviceId, deviceType, initialUserName, userName],
  );

  const createRoomForSource = useCallback(
    (nextSourceType: SourceType, mediaUrl?: string) => {
      socketRef.current?.emit('room:create', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
        sourceType: nextSourceType,
        mediaUrl,
      });
      setStatus(`Creating room (${nextSourceType})...`);
    },
    [deviceId, deviceType, initialUserName, userName],
  );

  const updateRoomSource = useCallback(
    (nextSourceType: SourceType, mediaUrl?: string) => {
      if (!roomId) {
        createRoomForSource(nextSourceType, mediaUrl);
        return;
      }

      socketRef.current?.emit('media:load', {
        roomId,
        sourceType: nextSourceType,
        mediaUrl,
      });
      setStatus(`Updating room source (${nextSourceType})...`);
    },
    [createRoomForSource, roomId],
  );

  const publishStream = useCallback(
    (stream: MediaStream, nextSourceType: SourceType, mediaUrl?: string) => {
      setSourceMediaUrl(mediaUrl ?? null);
      setPlaybackPositionMs(0);
      setIsPlaybackPaused(false);
      if (urlVideoRef.current) {
        urlVideoRef.current.pause();
        urlVideoRef.current.removeAttribute('src');
        urlVideoRef.current.load();
      }

      localStreamRef.current = stream;
      setSourceType(nextSourceType);

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.muted = true;
        void localVideoRef.current.play().catch(() => undefined);
      }

      updateRoomSource(nextSourceType, mediaUrl);
    },
    [updateRoomSource],
  );

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      publishStream(stream, 'webrtc_camera');
    } catch (error) {
      setErrorText(`Camera start failed: ${String(error)}`);
    }
  }, [publishStream]);

  const onPickVideoFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      if (localFileUrl) {
        URL.revokeObjectURL(localFileUrl);
      }

      const fileUrl = URL.createObjectURL(file);
      setLocalFileUrl(fileUrl);
      setSourceMediaUrl(`file://${encodeURIComponent(file.name)}`);

      const video = localVideoRef.current as StreamableVideoElement | null;
      if (!video) {
        setErrorText('Local video element is not ready');
        return;
      }

      video.srcObject = null;
      video.src = fileUrl;
      video.muted = true;
      await video.play();

      const stream = video.captureStream?.() ?? video.mozCaptureStream?.();
      if (!stream) {
        setErrorText('captureStream() is not supported by this browser');
        return;
      }

      publishStream(stream, 'webrtc_file', `file://${encodeURIComponent(file.name)}`);
    },
    [localFileUrl, publishStream],
  );

  const handlePlayUrl = useCallback(() => {
    const nextUrl = urlToPlay.trim();
    if (!nextUrl) return;
    stopLocalStream();
    setLocalFileUrl(null);
    setSourceMediaUrl(nextUrl);
    setSourceType('url');
    updateRoomSource('url', nextUrl);
  }, [stopLocalStream, updateRoomSource, urlToPlay]);

  const emitPlaybackAction = useCallback(
    (action: 'play' | 'pause' | 'seek', positionMs: number) => {
      if (!roomId || !canTransport) return;
      if (action === 'seek') {
        socketRef.current?.emit('media:seek', { roomId, toMs: positionMs });
      } else if (action === 'play') {
        socketRef.current?.emit('media:play', { roomId, atMs: positionMs });
      } else {
        socketRef.current?.emit('media:pause', { roomId, atMs: positionMs });
      }
    },
    [canTransport, roomId],
  );

  const copyText = useCallback(async (text: string | null) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied to clipboard');
    } catch {
      setErrorText('Cannot copy link');
    }
  }, []);

  const stopScanner = useCallback(() => {
    setScannerLoading(false);

    if (scannerTimerRef.current !== null) {
      window.clearInterval(scannerTimerRef.current);
      scannerTimerRef.current = null;
    }

    scannerControlsRef.current?.stop();
    scannerControlsRef.current = null;

    scannerStreamRef.current?.getTracks().forEach((track) => track.stop());
    scannerStreamRef.current = null;

    if (scannerVideoRef.current) {
      scannerVideoRef.current.srcObject = null;
    }

    setScannerActive(false);
  }, []);

  const handleScannedText = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text) return;

      let token = '';
      let waiterToken = '';
      try {
        const parsed = new URL(text);
        token = (parsed.searchParams.get('token') ?? parsed.searchParams.get('inviteToken') ?? '').trim();
        waiterToken = (parsed.searchParams.get('waiterToken') ?? '').trim();
      } catch {
        // Not a URL: ignore silently for now.
      }

      if (token) {
        setJoinTokenInput(token);
        joinByInviteToken(token);
        stopScanner();
        return;
      }

      if (waiterToken) {
        setClaimTokenInput(waiterToken);
        if (roomId || scannerMode === 'claim') {
          socketRef.current?.emit('waiter:claim', {
            waiterToken,
            roomId,
          });
          setStatus('Claiming waiter from scanned QR...');
        }
        stopScanner();
      }
    },
    [joinByInviteToken, roomId, scannerMode, stopScanner],
  );

  const startScanner = useCallback(async (mode: 'join' | 'claim') => {
    if (scannerLoading) return;

    stopScanner();
    setScannerMode(mode);
    setScannerError(null);

    const preview = scannerVideoRef.current;
    if (!preview) {
      setScannerError('Scanner preview element is not ready');
      return;
    }

    const BarcodeDetectorCtor = getBarcodeDetectorCtor();

    if (BarcodeDetectorCtor) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        scannerStreamRef.current = stream;
        setScannerActive(true);

        preview.srcObject = stream;
        void preview.play().catch(() => undefined);

        const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
        scannerTimerRef.current = window.setInterval(async () => {
          if (preview.readyState < 2) return;

          const codes = await detector.detect(preview);
          if (!codes.length) return;

          const first = codes[0]?.rawValue?.trim();
          if (!first) return;
          handleScannedText(first);
        }, 350);
        return;
      } catch {
        // Fallback to ZXing below.
      }
    }

    try {
      setScannerLoading(true);
      const { BrowserMultiFormatReader } = await import('@zxing/browser');
      const reader = new BrowserMultiFormatReader();
      const controls = await reader.decodeFromVideoDevice(
        undefined,
        preview,
        (result) => {
          if (!result) return;
          handleScannedText(result.getText());
        },
      );
      scannerControlsRef.current = controls as { stop: () => void };
      setScannerActive(true);
      setScannerLoading(false);
    } catch (error) {
      setScannerLoading(false);
      setScannerError(`Scanner start failed: ${String(error)}`);
      stopScanner();
    }
  }, [handleScannedText, scannerLoading, stopScanner]);

  useEffect(() => {
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? window.location.origin, {
      transports: ['websocket'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      setStatus('Connected');
      setErrorText(null);

      socket.emit('device:register', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
      });
    });

    socket.on('disconnect', () => {
      setConnected(false);
      setStatus('Disconnected');
    });

    socket.on('device:registered', () => {
      if (inviteTokenFromUrl) {
        joinByInviteToken(inviteTokenFromUrl);
      } else {
        registerWaiterIfNeeded();
      }
    });

    socket.on('waiter:registered', (payload: WaiterRegisteredPayload) => {
      setWaiterLink(payload.claimLink);
      setStatus('Waiter link is ready');
    });

    socket.on('room:created', (payload: RoomCreatedPayload) => {
      setRoomId(payload.roomId);
      setRoomInviteLink(payload.inviteLink);
      setWaiterLink(null);
      setStatus('Room created');
    });

    socket.on('room:joined', async (payload: JoinedRoomPayload) => {
      setRoomId(payload.room.roomId);
      setSourceType(payload.room.source.sourceType);
      setSourceMediaUrl(payload.room.source.mediaUrl ?? null);
      setPlaybackPositionMs(payload.room.playback?.positionMs ?? 0);
      setIsPlaybackPaused(payload.room.playback?.paused ?? true);
      setWaiterLink(null);
      setStatus('Joined room');

      if (payload.room.source.sourceType === 'url' && payload.room.source.mediaUrl) {
        setUrlToPlay(payload.room.source.mediaUrl);
      }

      const peers = payload.room.members.filter((member) => member.deviceId !== deviceId);
      if (localStreamRef.current) {
        for (const peer of peers) {
          await createOfferToPeer(peer.socketId);
        }
      }
    });

    socket.on('room:user_joined', async (payload: RoomUserJoinedPayload) => {
      if (payload.deviceId === deviceId) return;
      if (!localStreamRef.current) return;
      await createOfferToPeer(payload.socketId);
    });

    socket.on('room:user_left', (payload: RoomUserLeftPayload) => {
      cleanupPeer(payload.socketId);
    });

    socket.on('signal', async (payload: SignalPayload) => {
      const { from, data } = payload;
      const pc = createPeerConnection(from);

      if (data.type === 'offer' && data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        emitSignal(from, { type: 'answer', sdp: answer });
        return;
      }

      if (data.type === 'answer' && data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        return;
      }

      if (data.type === 'candidate' && data.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      }
    });

    socket.on('media:state_changed', (payload: MediaStateChangedPayload) => {
      setSourceType(payload.source.sourceType);
      setSourceMediaUrl(payload.source.mediaUrl ?? null);
      setPlaybackPositionMs(payload.playback.positionMs);
      setIsPlaybackPaused(payload.playback.paused);

      if (payload.source.sourceType === 'url' && payload.source.mediaUrl) {
        if (urlVideoRef.current && urlVideoRef.current.src !== payload.source.mediaUrl) {
          urlVideoRef.current.src = payload.source.mediaUrl;
        }
        setUrlToPlay(payload.source.mediaUrl);
        applyPlaybackToUrlVideo(payload.playback.positionMs, payload.playback.paused);
      }

      if (payload.source.sourceType === 'webrtc_file' && localVideoRef.current) {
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
      setErrorText(`${code}: ${message}`);
    });

    const peers = peersRef.current;

    return () => {
      socket.disconnect();
      socketRef.current = null;
      peers.forEach((pc) => pc.close());
      peers.clear();
      stopLocalStream();
      stopScanner();
    };
  }, [
    applyPlaybackToUrlVideo,
    cleanupPeer,
    createOfferToPeer,
    createPeerConnection,
    deviceId,
    deviceType,
    emitSignal,
    initialUserName,
    inviteTokenFromUrl,
    joinByInviteToken,
    registerWaiterIfNeeded,
    stopScanner,
    stopLocalStream,
    userName,
  ]);

  const claimWaiterByToken = useCallback(() => {
    if (!roomId || !claimTokenInput.trim()) return;
    socketRef.current?.emit('waiter:claim', {
      waiterToken: claimTokenInput.trim(),
      roomId,
    });
    setStatus('Claiming waiter...');
  }, [claimTokenInput, roomId]);

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: 16, fontFamily: 'sans-serif' }}>
      <h1>Watch Room</h1>

      <div style={{ marginBottom: 12, color: connected ? '#15803d' : '#b91c1c' }}>
        {connected ? 'Connected' : 'Disconnected'} | device: {deviceType} | id: {deviceId}
      </div>

      <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
        <label>
          Name:{' '}
          <input value={userName} onChange={(e) => setUserName(e.target.value)} />
        </label>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" onClick={startCamera}>
            Start camera stream
          </button>
          <label>
            <span style={{ marginRight: 6 }}>Open video file:</span>
            <input type="file" accept="video/*" onChange={onPickVideoFile} />
          </label>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            placeholder="Video URL (mp4/m3u/m3u8)"
            value={urlToPlay}
            onChange={(e) => setUrlToPlay(e.target.value)}
            style={{ minWidth: 420 }}
          />
          <button type="button" onClick={handlePlayUrl}>
            Play URL in room
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            placeholder="Invite token for room join"
            value={joinTokenInput}
            onChange={(e) => setJoinTokenInput(e.target.value)}
          />
          <button type="button" onClick={() => joinByInviteToken(joinTokenInput)}>
            Join by token
          </button>
          {!roomId && isMobileClient && !scannerActive && (
            <button type="button" onClick={() => void startScanner('join')}>
              {scannerLoading ? 'Загружаем сканер...' : 'Присоединиться к комнате'}
            </button>
          )}
          {roomId && isMobileClient && !scannerActive && (
            <button type="button" onClick={() => void startScanner('claim')}>
              {scannerLoading ? 'Загружаем сканер...' : 'Добавить устройства'}
            </button>
          )}
          {isMobileClient && scannerActive && (
            <button type="button" onClick={stopScanner}>
              Остановить сканер
            </button>
          )}
        </div>
        {scannerError && <div style={{ color: '#b91c1c' }}>{scannerError}</div>}
        {isMobileClient && scannerLoading && (
          <div style={{ color: '#666' }}>Подгружаем fallback-сканер...</div>
        )}
        {isMobileClient && scannerActive && (
          <video
            ref={scannerVideoRef}
            playsInline
            muted
            autoPlay
            style={{ width: '100%', maxWidth: 360, borderRadius: 8, background: '#000' }}
          />
        )}

        {roomId && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              placeholder="Waiter token to claim"
              value={claimTokenInput}
              onChange={(e) => setClaimTokenInput(e.target.value)}
            />
            <button type="button" onClick={claimWaiterByToken}>
              Claim waiter into this room
            </button>
          </div>
        )}
      </div>

      <div style={{ marginBottom: 16 }}>
        <div><strong>Status:</strong> {status}</div>
        {roomId && <div><strong>Room:</strong> {roomId}</div>}
        {sourceType && <div><strong>Source:</strong> {sourceType}</div>}
        {roomInviteLink && (
          <div>
            <strong>Invite:</strong> <a href={roomInviteLink}>{roomInviteLink}</a>
          </div>
        )}
        {!roomId && waiterLink && (
          <div>
            <strong>Waiter link:</strong> {waiterLink}
          </div>
        )}
        {errorText && <div style={{ color: '#b91c1c' }}>{errorText}</div>}
      </div>

      {qrImageSrc && (
        <div style={{ marginBottom: 16 }}>
          <h3>QR code</h3>
          <img src={qrImageSrc} alt="QR code" width={480} height={480} />
          <div style={{ marginTop: 10 }}>
            <div style={{ wordBreak: 'break-all' }}>{qrLink}</div>
            <button type="button" onClick={() => void copyText(qrLink)}>
              Copy link
            </button>
          </div>
        </div>
      )}

      {roomId && sourceType && (
        <div style={{ border: '1px solid #ddd', borderRadius: 8, padding: 12, marginBottom: 16 }}>
          <h3>Room playback</h3>
          <div style={{ marginBottom: 8 }}>
            Source: <strong>{sourceType}</strong>
          </div>

          {sourceType === 'url' ? (
            <video
              ref={urlVideoRef}
              src={sourceMediaUrl ?? undefined}
              controls
              muted={isMobileClient}
              playsInline
              style={{
                width: '100%',
                maxHeight: isMobileClient ? 180 : 320,
                background: '#000',
                marginBottom: 10,
              }}
            />
          ) : (
            <div style={{ color: '#666', marginBottom: 10 }}>
              {sourceType === 'webrtc_camera'
                ? 'Camera stream: pause/seek disabled.'
                : 'WebRTC file stream: playback controls are enabled for sync.'}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={!canTransport}
              onClick={() => emitPlaybackAction('play', playbackPositionMs)}
            >
              Play
            </button>
            <button
              type="button"
              disabled={!canTransport}
              onClick={() => emitPlaybackAction('pause', playbackPositionMs)}
            >
              Pause
            </button>
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.max(0, Math.min(1000, Math.round(playbackPositionMs / 1000)))}
              disabled={!canTransport}
              onChange={(e) => {
                const nextMs = Number(e.target.value) * 1000;
                setPlaybackPositionMs(nextMs);
                emitPlaybackAction('seek', nextMs);
              }}
            />
            <span style={{ minWidth: 160 }}>
              {Math.round(playbackPositionMs / 1000)}s | {isPlaybackPaused ? 'paused' : 'playing'}
            </span>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div style={{ border: '1px solid #ddd', borderRadius: 8, padding: 8 }}>
          <h3>Local stream</h3>
          <video
            ref={localVideoRef}
            playsInline
            controls
            autoPlay
            muted={isMobileClient}
            style={{
              width: '100%',
              maxHeight: isMobileClient ? 170 : 280,
              background: '#000',
            }}
            src={localFileUrl ?? undefined}
          />
        </div>

        <div>
          <h3>Remote streams</h3>
          <div style={{ display: 'grid', gap: 10 }}>
            {Object.entries(remoteStreams).map(([peerSocketId, stream]) => (
              <RemoteVideo
                key={peerSocketId}
                stream={stream}
                label={`peer ${peerSocketId}`}
                muted={isMobileClient}
                compact={isMobileClient}
              />
            ))}
            {Object.keys(remoteStreams).length === 0 && (
              <div style={{ color: '#666' }}>No remote streams yet.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default App;
