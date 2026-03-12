import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Alert,
  AppBar,
  Backdrop,
  Box,
  Button,
  Chip,
  CircularProgress,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Fab,
  Menu,
  MenuItem,
  Paper,
  SpeedDial,
  SpeedDialAction,
  SpeedDialIcon,
  Snackbar,
  Stack,
  TextField,
  Tooltip,
  Toolbar,
  Typography,
} from '@mui/material';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import AddLinkIcon from '@mui/icons-material/AddLink';
import ExitToAppIcon from '@mui/icons-material/ExitToApp';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import GroupAddIcon from '@mui/icons-material/GroupAdd';
import LinkIcon from '@mui/icons-material/Link';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import QrCode2Icon from '@mui/icons-material/QrCode2';
import QrCodeScannerIcon from '@mui/icons-material/QrCodeScanner';
import StopCircleIcon from '@mui/icons-material/StopCircle';
import VideocamIcon from '@mui/icons-material/Videocam';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import HighQualityIcon from '@mui/icons-material/HighQuality';
import AudiotrackIcon from '@mui/icons-material/Audiotrack';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import ShareIcon from '@mui/icons-material/Share';
import { io, Socket } from 'socket.io-client';
import { FitScreen } from '@mui/icons-material';
import type Hls from 'hls.js';

const SCANNER_REGION_ID = 'mobile-qr-scanner-region';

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
      durationMs?: number;
      publisherSocketId?: string;
    };
    playback?: {
      positionMs: number;
      paused: boolean;
      anchorStartedAtMs?: number | null;
      anchorPositionMs?: number | null;
    };
    members: RoomMember[];
  };
  inviteLink?: string;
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
  action?: 'play' | 'pause' | 'seek' | 'sync';
  source: {
    sourceType: SourceType;
    mediaUrl?: string;
    durationMs?: number;
    publisherSocketId?: string;
  };
  playback: {
    positionMs: number;
    paused: boolean;
    anchorStartedAtMs?: number | null;
    anchorPositionMs?: number | null;
  };
}

interface MediaControlRequestedPayload {
  roomId: string;
  action: 'play' | 'pause' | 'seek';
  positionMs: number;
}

interface StreamableVideoElement extends HTMLVideoElement {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
}

interface WebkitAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

interface NativeAudioTrackLike {
  id?: string;
  label?: string;
  language?: string;
  enabled: boolean;
}

interface AudioTrackHostVideoElement extends HTMLVideoElement {
  audioTracks?: ArrayLike<NativeAudioTrackLike>;
}

interface FullscreenElementLike extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface FullscreenDocumentLike extends Document {
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenElement?: Element | null;
}

interface QualityOption {
  level: number;
  label: string;
}

interface AudioTrackOption {
  index: number;
  label: string;
}

const webrtcLog = (...args: unknown[]) => {
  console.log('[WebRTC]', new Date().toISOString().slice(11, 23), ...args);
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

const isSafariBrowser = () => {
  const ua = navigator.userAgent;
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|EdgiOS|FxiOS|OPiOS|Android/i.test(ua);
};

const formatPlaybackClock = (ms: number, withHours: boolean) => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (withHours) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  const mm = Math.floor(totalSeconds / 60);
  return `${String(mm).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const normalizeDurationMs = (durationMs?: number | null) => {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) return 0;
  if (durationMs <= 0) return 0;
  return Math.round(durationMs);
};

const formatQualityLabel = (height?: number, bitrate?: number, fallback = 'Level') => {
  const parts: string[] = [];
  if (typeof height === 'number' && Number.isFinite(height) && height > 0) {
    parts.push(`${Math.round(height)}p`);
  }
  if (typeof bitrate === 'number' && Number.isFinite(bitrate) && bitrate > 0) {
    parts.push(`${Math.round(bitrate / 1000)} kbps`);
  }
  return parts.length ? parts.join(' · ') : fallback;
};

const FullscreenStreamVideo: React.FC<{
  stream: MediaStream;
  muted: boolean;
  volume: number;
  brightness: number;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  onClick?: () => void;
}> = ({ stream, muted, volume, brightness, videoRef, onClick }) => {
  const fallbackRef = useRef<HTMLVideoElement | null>(null);
  const ref = videoRef ?? fallbackRef;

  useEffect(() => {
    const video = ref.current;
    if (!video) return;

    video.muted = muted;
    video.volume = Math.max(0, Math.min(1, volume));
    video.srcObject = stream;
    void video.play().catch(() => {
      video.muted = true;
      void video.play().catch(() => undefined);
    });
  }, [muted, ref, stream, volume]);

  return (
    <video
      ref={ref}
      playsInline
      autoPlay
      muted={muted}
      onClick={onClick}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        background: '#000',
        filter: `brightness(${brightness})`,
        cursor: 'pointer',
      }}
    />
  );
};

const lightTheme = createTheme({
  palette: {
    mode: 'dark',
    background: {
      default: '#000000',
      paper: '#0a0a0a',
    },
  },
  shape: {
    borderRadius: 14,
  },
});

const App: React.FC = () => {
  const socketRef = useRef<Socket | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const roomIdRef = useRef<string | null>(null);
  const sourceTypeRef = useRef<SourceType | null>(null);
  const sourceMediaUrlRef = useRef<string | null>(null);
  const sourcePublisherSocketIdRef = useRef<string | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localFileCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localFileCanvasStreamRef = useRef<MediaStream | null>(null);
  const localFileAudioContextRef = useRef<AudioContext | null>(null);
  const localFileAudioSourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const localFileAudioDestinationNodeRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const localFileDrawRafRef = useRef<number | null>(null);
  const urlVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamVideoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scannerRegionRef = useRef<HTMLDivElement | null>(null);
  const scannerInstanceRef = useRef<{
    start: (
      cameraIdOrConfig: string | MediaTrackConstraints,
      configuration: unknown,
      qrCodeSuccessCallback: (decodedText: string) => void,
      qrCodeErrorCallback?: (errorMessage: string) => void,
    ) => Promise<null>;
    stop: () => Promise<void>;
    clear: () => void;
  } | null>(null);

  const deviceId = useMemo(() => getDeviceId(), []);
  const deviceType = useMemo(() => guessDeviceType(), []);
  const isSafariClient = useMemo(() => isSafariBrowser(), []);
  const isMobileClient = deviceType === 'phone';
  const initialUserName = useMemo(() => `${deviceType}-${deviceId.slice(-4)}`, [deviceId, deviceType]);

  const getInviteTokenFromUrl = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('token') ?? params.get('inviteToken') ?? '').trim();
  }, []);

  const replaceBrowserUrl = useCallback((nextPath: string) => {
    const target = nextPath || '/';
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current === target) return;
    window.history.replaceState({}, '', target);
  }, []);

  const replaceBrowserUrlFromInviteLink = useCallback(
    (inviteLink: string) => {
      try {
        const parsed = new URL(inviteLink, window.location.origin);
        replaceBrowserUrl(`${parsed.pathname}${parsed.search}${parsed.hash}`);
      } catch {
        replaceBrowserUrl('/');
      }
    },
    [replaceBrowserUrl],
  );

  const [connected, setConnected] = useState(false);
  const [userName, setUserName] = useState(initialUserName);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [roomInviteLink, setRoomInviteLink] = useState<string | null>(null);
  const [waiterLink, setWaiterLink] = useState<string | null>(null);
  const [urlToPlay, setUrlToPlay] = useState('');
  const [sourceType, setSourceType] = useState<SourceType | null>(null);
  const [sourceMediaUrl, setSourceMediaUrl] = useState<string | null>(null);
  const [sourcePublisherSocketId, setSourcePublisherSocketId] = useState<string | null>(null);
  const [playbackDurationMs, setPlaybackDurationMs] = useState(0);
  const [playbackAnchorStartedAtMs, setPlaybackAnchorStartedAtMs] = useState<number | null>(null);
  const [playbackAnchorPositionMs, setPlaybackAnchorPositionMs] = useState<number | null>(null);
  const [status, setStatus] = useState('Idle');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [joinTokenInput, setJoinTokenInput] = useState('');
  const [claimTokenInput, setClaimTokenInput] = useState('');
  const localFileUrlRef = useRef<string | null>(null);
  const [localPreviewStream, setLocalPreviewStream] = useState<MediaStream | null>(null);
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [isPlaybackPaused, setIsPlaybackPaused] = useState(true);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [scannerActive, setScannerActive] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const [scannerMode, setScannerMode] = useState<'join' | 'claim'>('join');
  const [scannerLoading, setScannerLoading] = useState(false);
  const [scannerDialogOpen, setScannerDialogOpen] = useState(false);
  const [scannerStatusText, setScannerStatusText] = useState('Idle');
  const [scannerLastDecodedText, setScannerLastDecodedText] = useState<string | null>(null);
  const [copiedMessage, setCopiedMessage] = useState<string | null>(null);
  const [joinDialogOpen, setJoinDialogOpen] = useState(false);
  const [urlDialogOpen, setUrlDialogOpen] = useState(false);
  const [claimDialogOpen, setClaimDialogOpen] = useState(false);
  const [controlsFabOpen, setControlsFabOpen] = useState(false);
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [topChromeVisible, setTopChromeVisible] = useState(false);
  const [bottomChromeVisible, setBottomChromeVisible] = useState(false);
  const [isPlayerFullscreen, setIsPlayerFullscreen] = useState(false);
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([]);
  const [selectedQualityLevel, setSelectedQualityLevel] = useState(-1);
  const [audioTrackOptions, setAudioTrackOptions] = useState<AudioTrackOption[]>([]);
  const [selectedAudioTrackIndex, setSelectedAudioTrackIndex] = useState(0);
  const [playbackVolume, setPlaybackVolume] = useState(1);
  const [safariUrlAutoplayMuted, setSafariUrlAutoplayMuted] = useState(false);
  const [urlAutoplayOnMount, setUrlAutoplayOnMount] = useState(false);
  const [playerBrightness, setPlayerBrightness] = useState(1);
  const [brightnessOsdText, setBrightnessOsdText] = useState<string | null>(null);
  const [qualityMenuAnchor, setQualityMenuAnchor] = useState<HTMLElement | null>(null);
  const [audioMenuAnchor, setAudioMenuAnchor] = useState<HTMLElement | null>(null);
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const bottomChromeHideTimerRef = useRef<number | null>(null);
  const mobileChromeHideTimerRef = useRef<number | null>(null);
  const playbackUiRafRef = useRef<number | null>(null);
  const playbackLabelRef = useRef<HTMLParagraphElement | null>(null);
  const playbackSliderRef = useRef<HTMLInputElement | null>(null);
  const isSliderDraggingRef = useRef(false);
  const playbackPositionMsRef = useRef(0);
  const playbackDurationMsRef = useRef(0);
  const playbackAnchorStartedAtMsRef = useRef<number | null>(null);
  const playbackAnchorPositionMsRef = useRef<number | null>(null);
  const isPlaybackPausedRef = useRef(true);
  const brightnessOsdTimerRef = useRef<number | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const usingNativeAudioTracksRef = useRef(false);
  const lastNonZeroVolumeRef = useRef(1);
  const safariUrlAutoplayMutedRef = useRef(false);
  const safariUrlSoundUnlockedRef = useRef(false);
  const pendingLocalFileStartupSyncRef = useRef(false);
  const pendingUrlStartupSyncRef = useRef(false);
  const pendingUrlAutoplayRef = useRef(false);
  const urlLoaderOverlayRef = useRef<HTMLDivElement | null>(null);
  const urlLoaderLabelRef = useRef<HTMLParagraphElement | null>(null);
  const urlLoaderVisibleRef = useRef(false);
  const urlLoaderLabelTextRef = useRef('Preparing video...');
  const urlLoaderShowTimerRef = useRef<number | null>(null);
  const urlLastProgressAtMsRef = useRef(0);
  const urlHasOpenedRef = useRef(false);
  const closeControlsFab = useCallback(() => {
    setControlsFabOpen(false);
  }, []);
  const updatePlaybackDuration = useCallback(
    (durationMs?: number | null, preserveOnZero = false) => {
      const normalized = normalizeDurationMs(durationMs);
      setPlaybackDurationMs((prev) => {
        if (normalized > 0) return normalized;
        return preserveOnZero ? prev : 0;
      });
    },
    [],
  );
  const closeQualityMenu = useCallback(() => setQualityMenuAnchor(null), []);
  const closeAudioMenu = useCallback(() => setAudioMenuAnchor(null), []);

  const clearPlaybackVariantOptions = useCallback(() => {
    setQualityOptions([]);
    setSelectedQualityLevel(-1);
    setAudioTrackOptions([]);
    setSelectedAudioTrackIndex(0);
    usingNativeAudioTracksRef.current = false;
    closeQualityMenu();
    closeAudioMenu();
  }, [closeAudioMenu, closeQualityMenu]);

  const cleanupHlsPlayer = useCallback(() => {
    const hls = hlsRef.current;
    if (hls) {
      hls.destroy();
      hlsRef.current = null;
    }
  }, []);

  const onSelectQualityLevel = useCallback((level: number) => {
    setSelectedQualityLevel(level);
    const hls = hlsRef.current;
    if (hls) {
      hls.currentLevel = level;
    }
    closeQualityMenu();
  }, [closeQualityMenu]);

  const onSelectAudioTrack = useCallback((trackIndex: number) => {
    setSelectedAudioTrackIndex(trackIndex);
    const hls = hlsRef.current;
    if (hls) {
      hls.audioTrack = trackIndex;
      closeAudioMenu();
      return;
    }
    if (usingNativeAudioTracksRef.current) {
      const video = urlVideoRef.current as AudioTrackHostVideoElement | null;
      const tracks = video?.audioTracks;
      if (tracks) {
        for (let index = 0; index < tracks.length; index += 1) {
          const track = tracks[index];
          if (track) {
            track.enabled = index === trackIndex;
          }
        }
      }
    }
    closeAudioMenu();
  }, [closeAudioMenu]);

  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);

  useEffect(() => {
    sourceTypeRef.current = sourceType;
  }, [sourceType]);

  useEffect(() => {
    sourceMediaUrlRef.current = sourceMediaUrl;
  }, [sourceMediaUrl]);

  useEffect(() => {
    sourcePublisherSocketIdRef.current = sourcePublisherSocketId;
  }, [sourcePublisherSocketId]);

  const inviteLinkFromUrl = useMemo(() => {
    const token = getInviteTokenFromUrl();
    if (!token) return null;
    return `${window.location.origin}/join?token=${encodeURIComponent(token)}`;
  }, [getInviteTokenFromUrl, roomId]);
  const qrLink = roomId ? (roomInviteLink ?? inviteLinkFromUrl) : waiterLink;
  const qrImageSrc = qrLink ? `/api/qr?url=${encodeURIComponent(qrLink)}&size=480` : null;
  const canTransport = sourceType !== null && sourceType !== 'webrtc_camera';
  const firstRemoteEntry = Object.entries(remoteStreams)[0] ?? null;
  const activeRemoteStream = firstRemoteEntry?.[1] ?? null;
  const showPlayer = Boolean(
    (roomId && sourceType) ||
    (sourceType === 'url' && sourceMediaUrl),
  );
  const syncUrlLoaderDom = useCallback(() => {
    if (urlLoaderLabelRef.current) {
      urlLoaderLabelRef.current.textContent = urlLoaderLabelTextRef.current;
    }
    if (urlLoaderOverlayRef.current) {
      urlLoaderOverlayRef.current.style.display = urlLoaderVisibleRef.current ? 'flex' : 'none';
      urlLoaderOverlayRef.current.style.opacity = urlLoaderVisibleRef.current ? '1' : '0';
      urlLoaderOverlayRef.current.style.pointerEvents = urlLoaderVisibleRef.current ? 'auto' : 'none';
    }
  }, []);
  const setUrlLoaderVisibility = useCallback((visible: boolean, label = 'Preparing video...', delayMs = 0) => {
    if (urlLoaderShowTimerRef.current !== null) {
      window.clearTimeout(urlLoaderShowTimerRef.current);
      urlLoaderShowTimerRef.current = null;
    }

    const apply = () => {
      urlLoaderLabelTextRef.current = label;
      urlLoaderVisibleRef.current = visible;
      syncUrlLoaderDom();
    };

    if (!visible) {
      apply();
      return;
    }

    if (delayMs > 0) {
      urlLoaderShowTimerRef.current = window.setTimeout(() => {
        urlLoaderShowTimerRef.current = null;
        apply();
      }, delayMs);
      return;
    }

    apply();
  }, [syncUrlLoaderDom]);
  useLayoutEffect(() => {
    syncUrlLoaderDom();
  }, [showPlayer, sourceType, syncUrlLoaderDom]);
  const hideUrlLoaderIfPlaybackAlive = useCallback(() => {
    const video = urlVideoRef.current;
    if (video) {
      if (video.paused) {
        return;
      }
      const hasCurrentData = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      const hasDuration = Number.isFinite(video.duration) && video.duration > 0;
      const hasBuffered = video.buffered.length > 0;
      if (!hasCurrentData && !hasDuration && !hasBuffered) {
        return;
      }
    }
    urlLastProgressAtMsRef.current = Date.now();
    urlHasOpenedRef.current = true;
    setUrlLoaderVisibility(false);
  }, [setUrlLoaderVisibility]);
  const maybeShowUrlBufferingLoader = useCallback((label = 'Buffering video...') => {
    const video = urlVideoRef.current;
    if (!video || sourceTypeRef.current !== 'url') return;
    if (isPlaybackPausedRef.current || video.paused || video.ended) return;
    if (Date.now() - urlLastProgressAtMsRef.current < 700) return;
    setUrlLoaderVisibility(true, label, 180);
  }, [setUrlLoaderVisibility]);
  useEffect(() => {
    if (sourceType === 'url' && sourceMediaUrl) {
      urlHasOpenedRef.current = false;
      urlLastProgressAtMsRef.current = 0;
      if (!isPlaybackPausedRef.current) {
        setUrlLoaderVisibility(true, 'Preparing video...');
      } else {
        setUrlLoaderVisibility(false);
      }
      return;
    }

    urlHasOpenedRef.current = false;
    urlLastProgressAtMsRef.current = 0;
    pendingUrlAutoplayRef.current = false;
    setUrlAutoplayOnMount(false);
    setUrlLoaderVisibility(false);
  }, [setUrlLoaderVisibility, sourceMediaUrl, sourceType]);
  useEffect(() => {
    if (sourceType !== 'url') {
      setUrlLoaderVisibility(false);
      return;
    }
    if (!urlHasOpenedRef.current) {
      setUrlLoaderVisibility(true, 'Preparing video...');
      return;
    }
    if (isPlaybackPaused) {
      setUrlLoaderVisibility(false);
      return;
    }
  }, [isPlaybackPaused, setUrlLoaderVisibility, sourceType]);
  const clearBottomChromeHideTimer = useCallback(() => {
    if (bottomChromeHideTimerRef.current !== null) {
      window.clearTimeout(bottomChromeHideTimerRef.current);
      bottomChromeHideTimerRef.current = null;
    }
  }, []);
  const clearMobileChromeHideTimer = useCallback(() => {
    if (mobileChromeHideTimerRef.current !== null) {
      window.clearTimeout(mobileChromeHideTimerRef.current);
      mobileChromeHideTimerRef.current = null;
    }
  }, []);
  const showBottomChrome = useCallback(() => {
    if (!showPlayer || isMobileClient) return;
    clearBottomChromeHideTimer();
    setBottomChromeVisible(true);
  }, [clearBottomChromeHideTimer, isMobileClient, showPlayer]);
  const hideBottomChrome = useCallback(() => {
    if (!showPlayer || isMobileClient) return;
    clearBottomChromeHideTimer();
    bottomChromeHideTimerRef.current = window.setTimeout(() => {
      setBottomChromeVisible(false);
      bottomChromeHideTimerRef.current = null;
    }, 140);
  }, [clearBottomChromeHideTimer, isMobileClient, showPlayer]);
  const showMobileBottomChrome = useCallback(() => {
    clearMobileChromeHideTimer();
    setBottomChromeVisible(true);
  }, [clearMobileChromeHideTimer]);
  const scheduleMobileBottomChromeHide = useCallback(() => {
    if (!showPlayer || !isMobileClient || isPlaybackPausedRef.current) return;
    clearMobileChromeHideTimer();
    mobileChromeHideTimerRef.current = window.setTimeout(() => {
      setBottomChromeVisible(false);
      mobileChromeHideTimerRef.current = null;
    }, 5000);
  }, [clearMobileChromeHideTimer, isMobileClient, showPlayer]);
  const showSideFabs = !showPlayer || isMobileClient || bottomChromeVisible;
  const effectiveDurationMs = playbackDurationMs > 0 ? playbackDurationMs : playbackPositionMs;
  const useHoursClock = effectiveDurationMs >= 3600000;
  const playbackLabel = `${formatPlaybackClock(playbackPositionMs, useHoursClock)} / ${formatPlaybackClock(effectiveDurationMs, useHoursClock)}`;
  const hasQualitySelector = qualityOptions.length > 0;
  const hasAudioSelector = audioTrackOptions.length > 1;
  const sliderMaxSeconds = Math.max(
    1,
    Math.round((playbackDurationMs > 0 ? playbackDurationMs : playbackPositionMs) / 1000),
  );
  const canSeekPlayback = canTransport;
  const canTogglePlayback = canTransport;
  const headerStatus = roomId ? 'In room' : status;
  const qrTitle = !roomId ? 'Invite me' : 'We are here';
  const qrHint = roomId
    ? 'Scan this code to join my room.'
    : 'Scan this code from any room participant device to add this waiter.';
  const isMuted = playbackVolume <= 0.001;

  const getActivePlaybackElement = useCallback(() => {
    if (sourceType === 'url') return urlVideoRef.current;
    return streamVideoRef.current;
  }, [sourceType]);

  const applyPlaybackVolume = useCallback((nextVolume: number) => {
    const normalizedVolume = Math.max(0, Math.min(1, nextVolume));
    if (normalizedVolume > 0) {
      lastNonZeroVolumeRef.current = normalizedVolume;
    }
    if (safariUrlAutoplayMutedRef.current) {
      safariUrlAutoplayMutedRef.current = false;
      setSafariUrlAutoplayMuted(false);
    }
    setPlaybackVolume(normalizedVolume);
    const video = getActivePlaybackElement();
    if (video) {
      video.volume = normalizedVolume;
      video.muted = isMobileClient ? true : normalizedVolume <= 0.001;
    }
  }, [getActivePlaybackElement, isMobileClient]);

  const adjustPlaybackVolume = useCallback((delta: number) => {
    applyPlaybackVolume(playbackVolume + delta);
  }, [applyPlaybackVolume, playbackVolume]);

  const togglePlaybackMute = useCallback(() => {
    if (isMuted) {
      applyPlaybackVolume(lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 1);
      return;
    }
    applyPlaybackVolume(0);
  }, [applyPlaybackVolume, isMuted]);

  const adjustPlayerBrightness = useCallback((delta: number) => {
    setPlayerBrightness((prev) => {
      const nextValue = Math.max(0.4, Math.min(1.6, prev + delta));
      setBrightnessOsdText(`Brightness ${Math.round(nextValue * 100)}%`);
      if (brightnessOsdTimerRef.current !== null) {
        window.clearTimeout(brightnessOsdTimerRef.current);
      }
      brightnessOsdTimerRef.current = window.setTimeout(() => {
        setBrightnessOsdText(null);
        brightnessOsdTimerRef.current = null;
      }, 1000);
      return nextValue;
    });
  }, []);

  const renderPlaybackUi = useCallback((positionMs: number) => {
    const durationMs = playbackDurationMsRef.current > 0
      ? playbackDurationMsRef.current
      : Math.max(0, positionMs);
    const withHours = durationMs >= 3600000;
    if (playbackLabelRef.current) {
      playbackLabelRef.current.textContent = `${formatPlaybackClock(positionMs, withHours)} / ${formatPlaybackClock(durationMs, withHours)}`;
    }
    const slider = playbackSliderRef.current;
    if (!slider || isSliderDraggingRef.current) return;
    const maxSeconds = Math.max(1, Math.round(durationMs / 1000));
    const valueSeconds = Math.max(0, Math.min(maxSeconds, Math.round(positionMs / 1000)));
    slider.max = String(maxSeconds);
    slider.value = String(valueSeconds);
  }, []);

  useEffect(() => {
    playbackPositionMsRef.current = playbackPositionMs;
    renderPlaybackUi(playbackPositionMs);
  }, [playbackPositionMs, renderPlaybackUi]);

  useEffect(() => {
    playbackDurationMsRef.current = playbackDurationMs;
    renderPlaybackUi(playbackPositionMsRef.current);
  }, [playbackDurationMs, renderPlaybackUi]);

  useEffect(() => {
    playbackAnchorStartedAtMsRef.current = playbackAnchorStartedAtMs;
  }, [playbackAnchorStartedAtMs]);

  useEffect(() => {
    playbackAnchorPositionMsRef.current = playbackAnchorPositionMs;
  }, [playbackAnchorPositionMs]);

  useEffect(() => {
    isPlaybackPausedRef.current = isPlaybackPaused;
    renderPlaybackUi(playbackPositionMsRef.current);
  }, [isPlaybackPaused, renderPlaybackUi]);

  useEffect(() => {
    const video = getActivePlaybackElement();
    if (!video) return;
    video.volume = Math.max(0, Math.min(1, playbackVolume));
    video.muted = safariUrlAutoplayMutedRef.current || isMobileClient || playbackVolume <= 0.001;
  }, [getActivePlaybackElement, isMobileClient, playbackVolume]);

  useEffect(() => {
    if (!showPlayer || !isMobileClient) {
      clearMobileChromeHideTimer();
      return;
    }
    if (!bottomChromeVisible || isPlaybackPaused) {
      clearMobileChromeHideTimer();
      return;
    }
    scheduleMobileBottomChromeHide();
  }, [
    bottomChromeVisible,
    clearMobileChromeHideTimer,
    isMobileClient,
    isPlaybackPaused,
    scheduleMobileBottomChromeHide,
    showPlayer,
  ]);

  useEffect(() => () => {
    if (brightnessOsdTimerRef.current !== null) {
      window.clearTimeout(brightnessOsdTimerRef.current);
      brightnessOsdTimerRef.current = null;
    }
    if (urlLoaderShowTimerRef.current !== null) {
      window.clearTimeout(urlLoaderShowTimerRef.current);
      urlLoaderShowTimerRef.current = null;
    }
    clearMobileChromeHideTimer();
  }, []);
  const renderQrSideFab = (margin?: boolean) => {
    if (!showPlayer || !qrImageSrc) return null;
    return (
      <Tooltip
        arrow
        placement="top-start"
        componentsProps={{
          tooltip: {
            sx: {
              bgcolor: '#ffffff',
              color: '#111827',
              boxShadow: '0 20px 48px rgba(0,0,0,0.28)',
              borderRadius: 1,
            },
          },
          arrow: {
            sx: {
              color: '#ffffff',
            },
          },
        }}
        title={
          <Stack
            spacing={1}
            sx={{
              p: 0.25,
              maxWidth: 280,
              color: '#111827',
            }}
          >
            <Typography variant="caption" textAlign="center" color="inherit">
              {qrTitle}
            </Typography>
            <Box
              component="img"
              src={qrImageSrc}
              alt="QR preview"
              sx={{
                width: 220,
                height: 220,
                borderRadius: 0.5,
                bgcolor: '#fff',
              }}
            />
            <Typography variant="caption" textAlign="center" sx={{ color: 'rgba(17, 24, 39, 0.78)' }}>
              {qrHint}
            </Typography>
          </Stack>
        }
      >
        <Fab
          color="primary"
          onClick={() => setQrDialogOpen(true)}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseEnter={showBottomChrome}
          onMouseLeave={hideBottomChrome}
          sx={{
            position: 'fixed',
            left: margin ? -74 : 16,
            bottom: margin ? 2 : 16,
            zIndex: 1306,
            transform: showSideFabs ? 'translateX(0)' : 'translateX(-155%)',
            transition: 'transform 220ms ease',
          }}
        >
          <QrCode2Icon />
        </Fab>
      </Tooltip>
    );
  };
  const renderControlsSpeedDial = (margin?: boolean) => (
    <Box
      sx={{
        position: 'fixed',
        right: margin ? -74 : 16,
        bottom: margin ? 2 : 16,
        zIndex: 1306,
        transform: showSideFabs ? 'translateX(0)' : 'translateX(155%)',
        transition: 'transform 220ms ease',
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseEnter={showBottomChrome}
      onMouseLeave={hideBottomChrome}
    >
      <SpeedDial
        ariaLabel="Controls"
        sx={{ zIndex: 1305 }}
        icon={<SpeedDialIcon icon={<VideocamIcon />} openIcon={<StopCircleIcon />} />}
        direction="up"
        open={controlsFabOpen}
        onOpen={(_event, reason) => {
          if (reason === 'mouseEnter' || reason === 'toggle') {
            setControlsFabOpen(true);
          }
        }}
        onClose={(_event, reason) => {
          if (reason === 'mouseLeave' || reason === 'toggle' || reason === 'escapeKeyDown') {
            setControlsFabOpen(false);
          }
        }}
        FabProps={{
          color: 'secondary',
          onClick: () => setControlsFabOpen((prev) => !prev),
        }}
      >
        {!roomId && (
          <SpeedDialAction
            icon={<GroupAddIcon />}
            tooltipTitle="Join room"
            onClick={() => {
              closeControlsFab();
              setJoinTokenInput((prev) => getInviteTokenFromUrl() || prev);
              setJoinDialogOpen(true);
            }}
          />
        )}
        {!showPlayer && (
          <SpeedDialAction
            icon={<LinkIcon />}
            tooltipTitle="Open URL"
            onClick={() => {
              closeControlsFab();
              setUrlDialogOpen(true);
            }}
          />
        )}
        {!showPlayer && (
          <SpeedDialAction
            icon={<VideocamIcon />}
            tooltipTitle="Start camera stream"
            onClick={() => {
              closeControlsFab();
              void startCamera();
            }}
          />
        )}
        {!showPlayer && (
          <SpeedDialAction
            icon={<FolderOpenIcon />}
            tooltipTitle="Open local file"
            onClick={() => {
              closeControlsFab();
              openLocalFilePicker();
            }}
          />
        )}
        {roomId && (
          <SpeedDialAction
            icon={<ShareIcon />}
            tooltipTitle="Share room"
            onClick={() => {
              closeControlsFab();
              void shareRoomLink();
            }}
          />
        )}
        {roomId && (
          <SpeedDialAction
            icon={<AddLinkIcon />}
            tooltipTitle="Claim user"
            onClick={() => {
              closeControlsFab();
              setClaimDialogOpen(true);
            }}
          />
        )}
        {isMobileClient && !scannerActive && !roomId && (
          <SpeedDialAction
            icon={<QrCodeScannerIcon />}
            tooltipTitle="Join by QR"
            onClick={() => {
              closeControlsFab();
              openScannerDialog('join');
            }}
          />
        )}
        {isMobileClient && !scannerActive && roomId && (
          <SpeedDialAction
            icon={<QrCodeScannerIcon />}
            tooltipTitle="Add by QR"
            onClick={() => {
              closeControlsFab();
              openScannerDialog('claim');
            }}
          />
        )}
        {isMobileClient && scannerActive && (
          <SpeedDialAction
            icon={<StopCircleIcon />}
            tooltipTitle="Stop scanner"
            onClick={() => {
              closeControlsFab();
              stopScanner();
            }}
          />
        )}
        {roomId && (
          <SpeedDialAction
            icon={<ExitToAppIcon />}
            tooltipTitle="Exit"
            onClick={() => {
              closeControlsFab();
              handleExitRoom();
            }}
          />
        )}
      </SpeedDial>
    </Box>
  );

  const exitPlayerFullscreen = useCallback(async () => {
    const fullscreenDoc = document as FullscreenDocumentLike;
    if (document.fullscreenElement && document.exitFullscreen) {
      await document.exitFullscreen();
      return;
    }
    if (fullscreenDoc.webkitFullscreenElement && fullscreenDoc.webkitExitFullscreen) {
      await fullscreenDoc.webkitExitFullscreen();
    }
  }, []);

  const togglePlayerFullscreen = useCallback(async () => {
    const target = playerShellRef.current as FullscreenElementLike | null;
    if (!target) return;
    const fullscreenDoc = document as FullscreenDocumentLike;
    const currentlyFullscreen = Boolean(document.fullscreenElement || fullscreenDoc.webkitFullscreenElement);
    if (!currentlyFullscreen) {
      if (target.requestFullscreen) {
        await target.requestFullscreen();
        return;
      }
      if (target.webkitRequestFullscreen) {
        await target.webkitRequestFullscreen();
      }
      return;
    }
    await exitPlayerFullscreen();
  }, [exitPlayerFullscreen]);

  useEffect(() => {
    const fullscreenDoc = document as FullscreenDocumentLike;
    const syncFullscreenState = () => {
      const current = document.fullscreenElement ?? fullscreenDoc.webkitFullscreenElement;
      setIsPlayerFullscreen(Boolean(current && playerShellRef.current && playerShellRef.current.contains(current)));
    };
    document.addEventListener('fullscreenchange', syncFullscreenState);
    document.addEventListener('webkitfullscreenchange', syncFullscreenState as EventListener);
    syncFullscreenState();
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreenState);
      document.removeEventListener('webkitfullscreenchange', syncFullscreenState as EventListener);
    };
  }, []);

  useEffect(() => {
    if (showPlayer) return;
    void exitPlayerFullscreen();
  }, [exitPlayerFullscreen, showPlayer]);

  useEffect(() => () => {
    clearBottomChromeHideTimer();
  }, [clearBottomChromeHideTimer]);

  useEffect(() => () => {
    if (playbackUiRafRef.current !== null) {
      window.cancelAnimationFrame(playbackUiRafRef.current);
      playbackUiRafRef.current = null;
    }
  }, []);

  const resetRoomState = useCallback(() => {
    if (playbackUiRafRef.current !== null) {
      window.cancelAnimationFrame(playbackUiRafRef.current);
      playbackUiRafRef.current = null;
    }
    if (urlLoaderShowTimerRef.current !== null) {
      window.clearTimeout(urlLoaderShowTimerRef.current);
      urlLoaderShowTimerRef.current = null;
    }
    isSliderDraggingRef.current = false;
    cleanupHlsPlayer();
    clearPlaybackVariantOptions();
    setRoomId(null);
    setRoomInviteLink(null);
    setSourceType(null);
    setSourceMediaUrl(null);
    setUrlAutoplayOnMount(false);
    setSourcePublisherSocketId(null);
    setPlaybackDurationMs(0);
    setPlaybackAnchorStartedAtMs(null);
    setPlaybackAnchorPositionMs(null);
    setPlaybackPositionMs(0);
    setIsPlaybackPaused(true);
    safariUrlAutoplayMutedRef.current = false;
    pendingLocalFileStartupSyncRef.current = false;
    pendingUrlStartupSyncRef.current = false;
    urlHasOpenedRef.current = false;
    urlLastProgressAtMsRef.current = 0;
    setSafariUrlAutoplayMuted(false);
    setUrlLoaderVisibility(false);
    setClaimTokenInput('');
    setRemoteStreams({});

    peersRef.current.forEach((pc) => pc.close());
    peersRef.current.clear();

    if (urlVideoRef.current) {
      urlVideoRef.current.pause();
      urlVideoRef.current.removeAttribute('src');
      urlVideoRef.current.load();
    }
  }, [clearPlaybackVariantOptions, cleanupHlsPlayer]);

  const enterWaiterMode = useCallback(() => {
    socketRef.current?.emit('waiter:register', {
      deviceId,
      deviceType,
    });
    setStatus('Waiter mode');
  }, [deviceId, deviceType]);

  const logLocalFileDebug = useCallback((step: string, details?: Record<string, unknown>) => {
    const payload = {
      step,
      ua: navigator.userAgent,
      sourceType: sourceTypeRef.current,
      roomId: roomIdRef.current,
      ...details,
    };
    console.info('[local-file-debug]', payload);
  }, []);

  const logUrlPlaybackDebug = useCallback((step: string, details?: Record<string, unknown>) => {
    const video = urlVideoRef.current;
    let buffered: Array<{ startMs: number; endMs: number }> = [];
    if (video) {
      try {
        buffered = Array.from({ length: video.buffered.length }, (_, index) => ({
          startMs: Math.round(video.buffered.start(index) * 1000),
          endMs: Math.round(video.buffered.end(index) * 1000),
        }));
      } catch {
        buffered = [];
      }
    }
    console.info('[url-playback-debug]', {
      step,
      ua: navigator.userAgent,
      roomId: roomIdRef.current,
      sourceType: sourceTypeRef.current,
      sourceMediaUrl: sourceMediaUrlRef.current,
      roomPlaybackPaused: isPlaybackPausedRef.current,
      roomPlaybackPositionMs: playbackPositionMsRef.current,
      hasVideo: Boolean(video),
      currentTimeMs: video ? Math.round(video.currentTime * 1000) : null,
      duration: video && Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null,
      paused: video?.paused ?? null,
      readyState: video?.readyState ?? null,
      networkState: video?.networkState ?? null,
      buffered,
      ...details,
    });
  }, []);

  const waitForVideoMetadata = useCallback((video: HTMLVideoElement) => {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const handleLoadedMetadata = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error('Video metadata failed to load'));
      };
      const cleanup = () => {
        video.removeEventListener('loadedmetadata', handleLoadedMetadata);
        video.removeEventListener('error', handleError);
      };

      video.addEventListener('loadedmetadata', handleLoadedMetadata, { once: true });
      video.addEventListener('error', handleError, { once: true });
    });
  }, []);

  const waitForVideoCurrentData = useCallback((video: HTMLVideoElement) => {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const handleReady = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error('Video frame failed to load'));
      };
      const cleanup = () => {
        video.removeEventListener('loadeddata', handleReady);
        video.removeEventListener('canplay', handleReady);
        video.removeEventListener('error', handleError);
      };

      video.addEventListener('loadeddata', handleReady, { once: true });
      video.addEventListener('canplay', handleReady, { once: true });
      video.addEventListener('error', handleError, { once: true });
    });
  }, []);

  const tryAutoplayUrlVideo = useCallback(async (video: HTMLVideoElement) => {
    logUrlPlaybackDebug('autoplay:attempt', {
      muted: video.muted,
      defaultMuted: video.defaultMuted,
    });
    if (isSafariClient) {
      if (safariUrlSoundUnlockedRef.current) {
        try {
          await video.play();
          logUrlPlaybackDebug('autoplay:success', { path: 'safari-unlocked' });
        } catch {
          logUrlPlaybackDebug('autoplay:fail', { path: 'safari-unlocked' });
        }
        return;
      }
      safariUrlAutoplayMutedRef.current = true;
      setSafariUrlAutoplayMuted(true);
      video.defaultMuted = true;
      video.muted = true;
      video.setAttribute('muted', '');
      try {
        await video.play();
        logUrlPlaybackDebug('autoplay:success', { path: 'safari-muted' });
      } catch {
        logUrlPlaybackDebug('autoplay:fail', { path: 'safari-muted' });
      }
      return;
    }
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      try {
        await waitForVideoCurrentData(video);
      } catch {
        logUrlPlaybackDebug('autoplay:fail', { path: 'wait-current-data' });
        return;
      }
    }
    try {
      await video.play();
      logUrlPlaybackDebug('autoplay:success', { path: 'direct' });
    } catch {
      logUrlPlaybackDebug('autoplay:fail', { path: 'direct' });
    }
  }, [isSafariClient, logUrlPlaybackDebug, waitForVideoCurrentData]);

  const tryAutoplayHiddenVideo = useCallback(async (video: HTMLVideoElement) => {
    try {
      await video.play();
      return;
    } catch {
      // Retry muted/inline for mobile browsers.
    }

    const wasMuted = video.muted;
    const previousPlaysInline = video.playsInline;
    video.muted = true;
    video.playsInline = true;

    try {
      await video.play();
    } finally {
      video.muted = wasMuted || true;
      video.playsInline = previousPlaysInline || true;
    }
  }, []);

  const applyPlaybackToUrlVideo = useCallback((positionMs: number, paused: boolean) => {
    const video = urlVideoRef.current;
    if (!video) return;
    const nextTimeSec = Math.max(0, positionMs / 1000);
    const currentTimeSec = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const seekDeltaSec = Math.abs(currentTimeSec - nextTimeSec);

    if (paused || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || seekDeltaSec > 1.2) {
      try {
        video.currentTime = nextTimeSec;
      } catch {
        // Ignore seek errors while metadata is not ready.
      }
    }

    if (paused) {
      if (!video.paused) {
        video.pause();
      }
    } else {
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return;
      }
      if (video.paused) {
        void tryAutoplayUrlVideo(video);
      }
    }
  }, [tryAutoplayUrlVideo]);

  const applyPlaybackSnapshot = useCallback(
    (playback?: {
      positionMs?: number;
      paused?: boolean;
      anchorStartedAtMs?: number | null;
      anchorPositionMs?: number | null;
    }) => {
      const paused = playback?.paused ?? true;
      const basePosition = Math.max(0, playback?.positionMs ?? 0);
      isPlaybackPausedRef.current = paused;
      playbackPositionMsRef.current = basePosition;
      setIsPlaybackPaused(paused);

      if (paused) {
        playbackAnchorStartedAtMsRef.current = null;
        playbackAnchorPositionMsRef.current = null;
        setPlaybackAnchorStartedAtMs(null);
        setPlaybackAnchorPositionMs(null);
        setPlaybackPositionMs(basePosition);
        return;
      }

      const anchorStartedAtMs =
        typeof playback?.anchorStartedAtMs === 'number'
          ? playback.anchorStartedAtMs
          : Date.now();
      const anchorPositionMs =
        typeof playback?.anchorPositionMs === 'number'
          ? Math.max(0, playback.anchorPositionMs)
          : basePosition;
      const livePositionMs = Math.max(0, anchorPositionMs + (Date.now() - anchorStartedAtMs));

      playbackAnchorStartedAtMsRef.current = anchorStartedAtMs;
      playbackAnchorPositionMsRef.current = anchorPositionMs;
      playbackPositionMsRef.current = livePositionMs;
      setPlaybackAnchorStartedAtMs(anchorStartedAtMs);
      setPlaybackAnchorPositionMs(anchorPositionMs);
      setPlaybackPositionMs(livePositionMs);
    },
    [],
  );

  const emitSyncState = useCallback(
    (paused: boolean, positionMs: number) => {
      if (!roomId) return;
      socketRef.current?.emit('sync:state', {
        roomId,
        paused,
        positionMs: Math.max(0, Math.round(positionMs)),
      });
    },
    [roomId],
  );

  const getLivePlaybackPositionMs = useCallback(() => {
    if (
      !isPlaybackPausedRef.current &&
      playbackAnchorStartedAtMsRef.current !== null &&
      playbackAnchorPositionMsRef.current !== null
    ) {
      const nextPosition =
        playbackAnchorPositionMsRef.current + (Date.now() - playbackAnchorStartedAtMsRef.current);
      if (playbackDurationMsRef.current > 0) {
        return Math.max(0, Math.min(playbackDurationMsRef.current, nextPosition));
      }
      return Math.max(0, nextPosition);
    }
    return Math.max(0, playbackPositionMsRef.current);
  }, []);

  useEffect(() => {
    if (
      isPlaybackPaused ||
      sourceType === 'url' ||
      playbackAnchorStartedAtMs === null ||
      playbackAnchorPositionMs === null
    ) {
      return;
    }

    const tick = () => {
      const nextPosition = getLivePlaybackPositionMs();
      playbackPositionMsRef.current = nextPosition;
      renderPlaybackUi(nextPosition);
      playbackUiRafRef.current = window.requestAnimationFrame(tick);
    };

    tick();
    return () => {
      if (playbackUiRafRef.current !== null) {
        window.cancelAnimationFrame(playbackUiRafRef.current);
        playbackUiRafRef.current = null;
      }
    };
  }, [
    getLivePlaybackPositionMs,
    isPlaybackPaused,
    playbackAnchorPositionMs,
    playbackAnchorStartedAtMs,
    renderPlaybackUi,
  ]);

  const applyLocalFileControl = useCallback(
    async (action: 'play' | 'pause' | 'seek', positionMs: number) => {
      const video = localVideoRef.current;
      if (!video) return;

      if (action === 'seek') {
        const nextSec = Math.max(0, positionMs / 1000);
        try {
          video.currentTime = nextSec;
        } catch {
          // Ignore seek errors while metadata is not ready.
        }
      }

      if (action === 'pause') {
        video.pause();
        const pausedPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
        setIsPlaybackPaused(true);
        setPlaybackAnchorStartedAtMs(null);
        setPlaybackAnchorPositionMs(null);
        setPlaybackPositionMs(pausedPositionMs);
        emitSyncState(true, pausedPositionMs);
        return;
      }

      if (action === 'play') {
        await video.play().catch(() => undefined);
        const playPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
        const now = Date.now();
        setIsPlaybackPaused(false);
        setPlaybackAnchorStartedAtMs(now);
        setPlaybackAnchorPositionMs(playPositionMs);
        setPlaybackPositionMs(playPositionMs);
        emitSyncState(false, playPositionMs);
        return;
      }

      const seekPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
      if (video.paused) {
        setIsPlaybackPaused(true);
        setPlaybackAnchorStartedAtMs(null);
        setPlaybackAnchorPositionMs(null);
      } else {
        const now = Date.now();
        setIsPlaybackPaused(false);
        setPlaybackAnchorStartedAtMs(now);
        setPlaybackAnchorPositionMs(seekPositionMs);
      }
      setPlaybackPositionMs(seekPositionMs);
      emitSyncState(video.paused, seekPositionMs);
    },
    [emitSyncState],
  );

  const stopLocalStream = useCallback(() => {
    if (localFileDrawRafRef.current !== null) {
      window.cancelAnimationFrame(localFileDrawRafRef.current);
      localFileDrawRafRef.current = null;
    }
    localFileCanvasStreamRef.current?.getTracks().forEach((track) => track.stop());
    localFileCanvasStreamRef.current = null;
    localFileAudioSourceNodeRef.current?.disconnect();
    localFileAudioDestinationNodeRef.current?.disconnect();
    localFileAudioSourceNodeRef.current = null;
    localFileAudioDestinationNodeRef.current = null;
    if (localFileAudioContextRef.current) {
      void localFileAudioContextRef.current.close().catch(() => undefined);
      localFileAudioContextRef.current = null;
    }
    localFileCanvasRef.current = null;
    if (localFileUrlRef.current) {
      URL.revokeObjectURL(localFileUrlRef.current);
      localFileUrlRef.current = null;
    }
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalPreviewStream(null);
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
      localVideoRef.current.removeAttribute('src');
      localVideoRef.current.load();
    }
  }, []);

  const createFilePlaybackStream = useCallback(async (video: StreamableVideoElement) => {
    logLocalFileDebug('stream:create:start', {
      readyState: video.readyState,
      currentTime: video.currentTime,
      paused: video.paused,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
    });
    const nativeStream = video.captureStream?.() ?? video.mozCaptureStream?.();
    if (nativeStream) {
      logLocalFileDebug('stream:create:native', {
        videoTracks: nativeStream.getVideoTracks().length,
        audioTracks: nativeStream.getAudioTracks().length,
      });
      return nativeStream;
    }

    const canvas = document.createElement('canvas');
    const width = Math.max(1, video.videoWidth || 1280);
    const height = Math.max(1, video.videoHeight || 720);
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    const canvasStream =
      typeof canvas.captureStream === 'function' ? canvas.captureStream(30) : null;
    if (!context || !canvasStream) {
      logLocalFileDebug('stream:create:canvas-unavailable', {
        hasContext: Boolean(context),
        hasCanvasCaptureStream: typeof canvas.captureStream === 'function',
      });
      return null;
    }

    const drawFrame = () => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.ended) {
        const nextWidth = Math.max(1, video.videoWidth || canvas.width);
        const nextHeight = Math.max(1, video.videoHeight || canvas.height);
        if (canvas.width !== nextWidth) {
          canvas.width = nextWidth;
        }
        if (canvas.height !== nextHeight) {
          canvas.height = nextHeight;
        }
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      localFileDrawRafRef.current = window.requestAnimationFrame(drawFrame);
    };

    drawFrame();
    localFileCanvasRef.current = canvas;
    localFileCanvasStreamRef.current = canvasStream;

    const composedStream = new MediaStream();
    canvasStream.getVideoTracks().forEach((track) => composedStream.addTrack(track));
    logLocalFileDebug('stream:create:canvas-video', {
      canvasVideoTracks: canvasStream.getVideoTracks().length,
    });

    const AudioContextCtor = window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext;
    if (AudioContextCtor) {
      try {
        logLocalFileDebug('stream:create:audio-fallback:start', {
          audioContextSupported: true,
        });
        const audioContext = new AudioContextCtor();
        const sourceNode = audioContext.createMediaElementSource(video);
        const destinationNode = audioContext.createMediaStreamDestination();
        sourceNode.connect(destinationNode);
        destinationNode.stream.getAudioTracks().forEach((track) => composedStream.addTrack(track));
        if (audioContext.state === 'suspended') {
          logLocalFileDebug('stream:create:audio-fallback:resume:start', {
            audioState: audioContext.state,
          });
          await Promise.race([
            audioContext.resume().catch(() => undefined),
            new Promise((resolve) => window.setTimeout(resolve, 300)),
          ]);
          logLocalFileDebug('stream:create:audio-fallback:resume:end', {
            audioState: audioContext.state,
          });
        }
        localFileAudioContextRef.current = audioContext;
        localFileAudioSourceNodeRef.current = sourceNode;
        localFileAudioDestinationNodeRef.current = destinationNode;
        logLocalFileDebug('stream:create:audio-fallback', {
          audioState: audioContext.state,
          audioTracks: destinationNode.stream.getAudioTracks().length,
        });
      } catch (error) {
        console.warn('Local file audio capture fallback failed', error);
        logLocalFileDebug('stream:create:audio-fallback-failed', {
          error: String(error),
        });
      }
    }

    logLocalFileDebug('stream:create:done', {
      videoTracks: composedStream.getVideoTracks().length,
      audioTracks: composedStream.getAudioTracks().length,
    });
    return composedStream;
  }, [logLocalFileDebug]);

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
    [cleanupPeer, emitSignal],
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

  const registerWaiterIfNeeded = useCallback(() => {
    if (roomId) return;
    if (localStreamRef.current) return;
    if (getInviteTokenFromUrl()) return;

    socketRef.current?.emit('waiter:register', {
      deviceId,
      deviceType,
    });
    setStatus('Waiter mode');
  }, [deviceId, deviceType, getInviteTokenFromUrl, roomId]);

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
    (nextSourceType: SourceType, mediaUrl?: string, durationMs?: number) => {
      socketRef.current?.emit('room:create', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
        sourceType: nextSourceType,
        mediaUrl,
        durationMs,
      });
      setStatus(`Creating room (${nextSourceType})...`);
    },
    [deviceId, deviceType, initialUserName, userName],
  );

  const updateRoomSource = useCallback(
    (nextSourceType: SourceType, mediaUrl?: string, durationMs?: number) => {
      if (!roomId) {
        createRoomForSource(nextSourceType, mediaUrl, durationMs);
        return;
      }

      socketRef.current?.emit('media:load', {
        roomId,
        sourceType: nextSourceType,
        mediaUrl,
        durationMs,
      });
      setStatus(`Updating room source (${nextSourceType})...`);
    },
    [createRoomForSource, roomId],
  );

  const publishStream = useCallback(
    (
      stream: MediaStream,
      nextSourceType: SourceType,
      mediaUrl?: string,
      durationMs?: number,
    ) => {
      setSourceMediaUrl(mediaUrl ?? null);
      setPlaybackDurationMs(normalizeDurationMs(durationMs));
      setPlaybackPositionMs(0);
      setIsPlaybackPaused(false);
      if (urlVideoRef.current) {
        urlVideoRef.current.pause();
        urlVideoRef.current.removeAttribute('src');
        urlVideoRef.current.load();
      }

      localStreamRef.current = stream;
      setLocalPreviewStream(stream);
      setSourceType(nextSourceType);
      setPlaybackAnchorStartedAtMs(Date.now());
      setPlaybackAnchorPositionMs(0);
      pendingLocalFileStartupSyncRef.current = nextSourceType === 'webrtc_file';

      updateRoomSource(nextSourceType, mediaUrl, durationMs);
      if (nextSourceType === 'webrtc_file' && roomId) {
        window.setTimeout(() => {
          const video = localVideoRef.current;
          if (!video || !roomIdRef.current || sourceTypeRef.current !== 'webrtc_file') return;
          const nextPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
          emitSyncState(video.paused, nextPositionMs);
          pendingLocalFileStartupSyncRef.current = false;
        }, 0);
      }
    },
    [emitSyncState, roomId, updateRoomSource],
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
      logLocalFileDebug('file:pick', {
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
      });

      if (localFileUrlRef.current) {
        URL.revokeObjectURL(localFileUrlRef.current);
        localFileUrlRef.current = null;
      }

      const fileUrl = URL.createObjectURL(file);
      localFileUrlRef.current = fileUrl;
      setSourceMediaUrl(`file://${encodeURIComponent(file.name)}`);

      const video = localVideoRef.current as StreamableVideoElement | null;
      if (!video) {
        logLocalFileDebug('file:video-missing');
        setErrorText('Local video element is not ready');
        return;
      }

      try {
        video.srcObject = null;
        video.src = fileUrl;
        video.muted = true;
        video.defaultMuted = true;
        video.playsInline = true;
        video.load();
        logLocalFileDebug('file:video-assigned', {
          readyState: video.readyState,
          networkState: video.networkState,
        });

        const initialPlayAttempt = video.play().then(
          () => {
            logLocalFileDebug('file:initial-play:resolved', {
              currentTime: video.currentTime,
              paused: video.paused,
              readyState: video.readyState,
            });
          },
          (error) => {
            logLocalFileDebug('file:initial-play:rejected', {
              error: String(error),
              paused: video.paused,
              readyState: video.readyState,
            });
          },
        );
        await waitForVideoMetadata(video);
        logLocalFileDebug('file:metadata-ready', {
          duration: video.duration,
          readyState: video.readyState,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
        });
        await initialPlayAttempt;
        if (video.paused) {
          logLocalFileDebug('file:autoplay-hidden:start', {
            paused: video.paused,
            readyState: video.readyState,
          });
          await tryAutoplayHiddenVideo(video);
          logLocalFileDebug('file:autoplay-hidden:done', {
            paused: video.paused,
            currentTime: video.currentTime,
            readyState: video.readyState,
          });
        }
        await waitForVideoCurrentData(video);
        logLocalFileDebug('file:current-data-ready', {
          currentTime: video.currentTime,
          paused: video.paused,
          readyState: video.readyState,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
        });

        const stream = await createFilePlaybackStream(video);
        if (!stream || stream.getVideoTracks().length === 0) {
          logLocalFileDebug('file:stream-missing-video', {
            hasStream: Boolean(stream),
            videoTracks: stream?.getVideoTracks().length ?? 0,
            audioTracks: stream?.getAudioTracks().length ?? 0,
          });
          setErrorText('Local video streaming is not supported by this browser');
          return;
        }

        const durationMs = Number.isFinite(video.duration)
          ? Math.max(0, Math.round(video.duration * 1000))
          : 0;
        logLocalFileDebug('file:publish', {
          durationMs,
          streamVideoTracks: stream.getVideoTracks().length,
          streamAudioTracks: stream.getAudioTracks().length,
        });
        publishStream(
          stream,
          'webrtc_file',
          `file://${encodeURIComponent(file.name)}`,
          durationMs,
        );
      } catch (error) {
        logLocalFileDebug('file:failed', {
          error: String(error),
          readyState: video.readyState,
          networkState: video.networkState,
          paused: video.paused,
          currentTime: video.currentTime,
        });
        setErrorText(`Local file open failed: ${String(error)}`);
      }
    },
    [
      createFilePlaybackStream,
      logLocalFileDebug,
      publishStream,
      tryAutoplayHiddenVideo,
      waitForVideoCurrentData,
      waitForVideoMetadata,
    ],
  );

  const handlePlayUrl = useCallback(() => {
    const nextUrl = urlToPlay.trim();
    if (!nextUrl) return;
    stopLocalStream();
    const now = Date.now();
    urlHasOpenedRef.current = false;
    urlLastProgressAtMsRef.current = 0;
    playbackPositionMsRef.current = 0;
    playbackAnchorStartedAtMsRef.current = now;
    playbackAnchorPositionMsRef.current = 0;
    isPlaybackPausedRef.current = false;
    setUrlLoaderVisibility(true, 'Preparing video...');
    flushSync(() => {
      setSourceMediaUrl(nextUrl);
      setSourceType('url');
      setIsPlaybackPaused(false);
      setUrlAutoplayOnMount(true);
      setPlaybackAnchorStartedAtMs(now);
      setPlaybackAnchorPositionMs(0);
      setPlaybackPositionMs(0);
    });
    pendingUrlStartupSyncRef.current = true;
    pendingUrlAutoplayRef.current = true;
    if (!isSafariClient) {
      cleanupHlsPlayer();
      clearPlaybackVariantOptions();
      const video = urlVideoRef.current;
      if (video) {
        if (video.getAttribute('src') !== nextUrl) {
          video.removeAttribute('src');
          video.src = nextUrl;
          logUrlPlaybackDebug('native:src-assigned', { path: 'creator-gesture' });
        }
        video.preload = 'auto';
        video.load();
        logUrlPlaybackDebug('native:load', { path: 'creator-gesture' });
        void video.play()
          .then(() => {
            logUrlPlaybackDebug('autoplay:success', { path: 'creator-gesture-direct' });
          })
          .catch(() => {
            logUrlPlaybackDebug('autoplay:fail', { path: 'creator-gesture-direct' });
          });
      }
    }
    updateRoomSource('url', nextUrl);
  }, [
    clearPlaybackVariantOptions,
    cleanupHlsPlayer,
    isSafariClient,
    logUrlPlaybackDebug,
    setUrlLoaderVisibility,
    stopLocalStream,
    updateRoomSource,
    urlToPlay,
  ]);

  const emitPlaybackAction = useCallback(
    (action: 'play' | 'pause' | 'seek', positionMs: number) => {
      if (!roomId || !canTransport) return;
      const boundedPositionMs =
        playbackDurationMs > 0
          ? Math.min(playbackDurationMs, Math.max(0, positionMs))
          : Math.max(0, positionMs);
      const nextPositionMs =
        action === 'seek' ? boundedPositionMs : getLivePlaybackPositionMs();
      if (sourceType === 'webrtc_file') {
        const currentSocketId = socketRef.current?.id;
        const isPublisher = Boolean(
          sourcePublisherSocketId &&
            currentSocketId &&
            sourcePublisherSocketId === currentSocketId,
        );

        if (isPublisher) {
          void applyLocalFileControl(action, nextPositionMs);
          return;
        }

        socketRef.current?.emit('media:control_request', {
          roomId,
          action,
          positionMs: nextPositionMs,
        });
        return;
      }

      if (sourceType === 'url' && action === 'seek') {
        setUrlLoaderVisibility(true, 'Buffering video...', 0);
      }

      if (action === 'seek') {
        socketRef.current?.emit('media:seek', { roomId, toMs: nextPositionMs });
      } else if (action === 'play') {
        socketRef.current?.emit('media:play', { roomId, atMs: nextPositionMs });
      } else {
        socketRef.current?.emit('media:pause', { roomId, atMs: nextPositionMs });
      }
    },
    [
      applyLocalFileControl,
      canTransport,
      getLivePlaybackPositionMs,
      playbackDurationMs,
      roomId,
      setUrlLoaderVisibility,
      sourcePublisherSocketId,
      sourceType,
    ],
  );

  const togglePlaybackFromSurface = useCallback(() => {
    if (!canTogglePlayback) return;
    emitPlaybackAction(
      isPlaybackPausedRef.current ? 'play' : 'pause',
      getLivePlaybackPositionMs(),
    );
  }, [canTogglePlayback, emitPlaybackAction, getLivePlaybackPositionMs]);

  const handlePlayerSurfaceTap = useCallback(() => {
    if (safariUrlAutoplayMutedRef.current && urlVideoRef.current) {
      safariUrlAutoplayMutedRef.current = false;
      safariUrlSoundUnlockedRef.current = true;
      setSafariUrlAutoplayMuted(false);
      urlVideoRef.current.defaultMuted = false;
      urlVideoRef.current.removeAttribute('muted');
      urlVideoRef.current.muted = isMobileClient ? true : isMuted;
      urlVideoRef.current.volume = Math.max(0, Math.min(1, playbackVolume));
      return;
    }

    if (!isMobileClient) {
      togglePlaybackFromSurface();
      return;
    }

    if (!bottomChromeVisible) {
      showMobileBottomChrome();
      if (!isPlaybackPausedRef.current) {
        scheduleMobileBottomChromeHide();
      }
      return;
    }

    togglePlaybackFromSurface();
  }, [
    bottomChromeVisible,
    isMuted,
    isMobileClient,
    playbackVolume,
    scheduleMobileBottomChromeHide,
    showMobileBottomChrome,
    togglePlaybackFromSurface,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();
      const isEditable =
        target?.isContentEditable ||
        tagName === 'input' ||
        tagName === 'textarea' ||
        tagName === 'select' ||
        target?.getAttribute('role') === 'textbox';
      if (isEditable) return;

      if (event.code === 'Space') {
        if (!showPlayer) return;
        event.preventDefault();
        togglePlaybackFromSurface();
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        adjustPlaybackVolume(0.05);
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        adjustPlaybackVolume(-0.05);
        return;
      }

      if (event.key === 'ArrowRight') {
        if (!canSeekPlayback) return;
        event.preventDefault();
        emitPlaybackAction('seek', getLivePlaybackPositionMs() + 10000);
        return;
      }

      if (event.key === 'ArrowLeft') {
        if (!canSeekPlayback) return;
        event.preventDefault();
        emitPlaybackAction('seek', getLivePlaybackPositionMs() - 10000);
        return;
      }

      if (event.code === 'Minus' || event.code === 'NumpadSubtract') {
        event.preventDefault();
        adjustPlayerBrightness(-0.05);
        return;
      }

      if (event.code === 'Equal' || event.code === 'NumpadAdd') {
        event.preventDefault();
        adjustPlayerBrightness(0.05);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    adjustPlaybackVolume,
    adjustPlayerBrightness,
    canSeekPlayback,
    emitPlaybackAction,
    getLivePlaybackPositionMs,
    showPlayer,
    togglePlaybackFromSurface,
  ]);

  const copyText = useCallback(async (text: string | null) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessage(`ссылка ${text} скопирована`);
    } catch {
      setErrorText('Cannot copy link');
    }
  }, []);

  const shareRoomLink = useCallback(async () => {
    const shareUrl = roomInviteLink ?? inviteLinkFromUrl;
    if (!shareUrl) return;

    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Watch room',
          text: 'Join my room',
          url: shareUrl,
        });
        return;
      }
    } catch (error) {
      if (
        error instanceof DOMException &&
        (error.name === 'AbortError' || error.name === 'NotAllowedError')
      ) {
        return;
      }
    }

    await copyText(shareUrl);
  }, [copyText, inviteLinkFromUrl, roomInviteLink]);

  const handleExitRoom = useCallback(() => {
    if (!roomId) return;

    if (sourceType === 'url') {
      socketRef.current?.emit('room:leave', { roomId });
      stopLocalStream();
      // room:left handler will reset state and either re-join (if token in URL) or enter waiter mode
      return;
    }

    const currentSocketId = socketRef.current?.id;
    const isStreamOwner = Boolean(
      sourcePublisherSocketId &&
        currentSocketId &&
        sourcePublisherSocketId === currentSocketId,
    );

    stopLocalStream();
    if (isStreamOwner) {
      socketRef.current?.emit('room:close', { roomId });
      setStatus('Closing room...');
      return;
    }

    socketRef.current?.emit('room:leave', { roomId });
    setStatus('Leaving room...');
  }, [roomId, sourcePublisherSocketId, sourceType, stopLocalStream]);

  const handleJoinFromDialog = useCallback(() => {
    const token = joinTokenInput.trim();
    if (!token) return;
    joinByInviteToken(token);
    setJoinDialogOpen(false);
    closeControlsFab();
  }, [closeControlsFab, joinByInviteToken, joinTokenInput]);

  const handleOpenUrlFromDialog = useCallback(() => {
    const nextUrl = urlToPlay.trim();
    if (!nextUrl) return;
    handlePlayUrl();
    setUrlDialogOpen(false);
    closeControlsFab();
  }, [closeControlsFab, handlePlayUrl, urlToPlay]);

  const handleClaimFromDialog = useCallback(() => {
    const token = claimTokenInput.trim();
    if (!roomId || !token) return;
    socketRef.current?.emit('waiter:claim', {
      waiterToken: token,
      roomId,
    });
    setStatus('Claiming waiter...');
    setClaimDialogOpen(false);
    closeControlsFab();
  }, [claimTokenInput, closeControlsFab, roomId]);

  const openLocalFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const openScannerDialog = useCallback((mode: 'join' | 'claim') => {
    setScannerError(null);
    setScannerMode(mode);
    setScannerStatusText(mode === 'claim' ? 'Preparing waiter scanner...' : 'Preparing invite scanner...');
    setScannerLastDecodedText(null);
    setScannerDialogOpen(true);
  }, []);

  const stopScanner = useCallback(() => {
    setScannerLoading(false);
    setScannerStatusText('Scanner stopped');
    const scanner = scannerInstanceRef.current;
    scannerInstanceRef.current = null;
    if (scanner) {
      void scanner.stop().catch(() => undefined).finally(() => {
        try {
          scanner.clear();
        } catch {
          // Ignore scanner clear errors during teardown.
        }
      });
    }

    if (scannerRegionRef.current) {
      scannerRegionRef.current.innerHTML = '';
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
        setScannerDialogOpen(false);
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
        setScannerDialogOpen(false);
        return;
      }
    },
    [joinByInviteToken, roomId, scannerMode, stopScanner],
  );

  const startScanner = useCallback(async (mode: 'join' | 'claim') => {
    if (scannerLoading) return;

    stopScanner();
    setScannerMode(mode);
    setScannerError(null);
    setScannerLoading(true);
    setScannerStatusText('Opening camera...');
    setScannerLastDecodedText(null);

    const region = scannerRegionRef.current;
    if (!region) {
      setScannerError('Scanner region element is not ready');
      setScannerLoading(false);
      setScannerStatusText('Scanner region is not ready');
      return;
    }

    try {
      setScannerActive(true);
      setScannerStatusText('Loading scanner engine...');
      region.innerHTML = '';
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
      const scanner = new Html5Qrcode(SCANNER_REGION_ID, {
        verbose: false,
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        useBarCodeDetectorIfSupported: true,
      });
      scannerInstanceRef.current = scanner as {
        start: (
          cameraIdOrConfig: string | MediaTrackConstraints,
          configuration: unknown,
          qrCodeSuccessCallback: (decodedText: string) => void,
          qrCodeErrorCallback?: (errorMessage: string) => void,
        ) => Promise<null>;
        stop: () => Promise<void>;
        clear: () => void;
      };
      await scanner.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: { width: 240, height: 240 },
          aspectRatio: 1,
          disableFlip: false,
        },
        (decodedText: string) => {
          setScannerLastDecodedText(decodedText);
          setScannerStatusText('QR detected. Parsing...');
          handleScannedText(decodedText);
        },
        () => {
          // Ignore scan misses; they are expected while polling frames.
        },
      );
      setScannerLoading(false);
      setScannerStatusText('Camera opened. Looking for QR...');
    } catch (error) {
      setScannerLoading(false);
      setScannerStatusText('Scanner failed to start');
      setScannerError(`Scanner start failed: ${String(error)}`);
      stopScanner();
    }
  }, [handleScannedText, scannerLoading, stopScanner]);

  useEffect(() => {
    const video = urlVideoRef.current;
    if (!video || sourceType !== 'url' || !sourceMediaUrl) {
      logUrlPlaybackDebug('source:init:skip', {
        reason: !video ? 'missing-video' : !sourceType ? 'missing-source-type' : 'missing-source-media-url',
      });
      cleanupHlsPlayer();
      clearPlaybackVariantOptions();
      return;
    }

    logUrlPlaybackDebug('source:init:start');

    let cancelled = false;
    let nativeReady = false;
    let hlsFallbackTriggered = false;
    let nativeFallbackTimer: number | null = null;
    let nativeActivityAtMs = Date.now();
    const nativeInitAtMs = Date.now();

    const hasNativeResponse = () => {
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return true;
      if (Number.isFinite(video.duration) && video.duration > 0) return true;
      if (video.buffered.length > 0) {
        try {
          if (video.buffered.end(video.buffered.length - 1) > 0) return true;
        } catch {
          return true;
        }
      }
      return false;
    };

    const applyNativeAudioTracks = () => {
      const maybeTracks = (video as AudioTrackHostVideoElement).audioTracks;
      if (!maybeTracks || maybeTracks.length <= 1) return;
      usingNativeAudioTracksRef.current = true;
      const nextAudioOptions: AudioTrackOption[] = [];
      let selectedIndex = 0;
      for (let index = 0; index < maybeTracks.length; index += 1) {
        const track = maybeTracks[index];
        if (!track) continue;
        nextAudioOptions.push({
          index,
          label: track.label || track.language || `Track ${index + 1}`,
        });
        if (track.enabled) selectedIndex = index;
      }
      setAudioTrackOptions(nextAudioOptions);
      setSelectedAudioTrackIndex(selectedIndex);
    };

    const loadWithHlsFallback = async (reason: string) => {
      if (cancelled || hlsFallbackTriggered) return;
      hlsFallbackTriggered = true;
      cleanupHlsPlayer();
      clearPlaybackVariantOptions();
      usingNativeAudioTracksRef.current = false;

      const HlsModule = await import('hls.js').catch(() => null);
      const HlsCtor = HlsModule?.default;
      if (cancelled || !HlsCtor) {
        return;
      }

      if (HlsCtor.isSupported()) {
        const hls = new HlsCtor({
          capLevelToPlayerSize: true,
          enableWorker: true,
        });
        hlsRef.current = hls;
        logUrlPlaybackDebug('hls:attach');
        hls.attachMedia(video);
        hls.on(HlsCtor.Events.MEDIA_ATTACHED, () => {
          logUrlPlaybackDebug('hls:media-attached');
          setUrlLoaderVisibility(true, 'Preparing video...');
          logUrlPlaybackDebug('hls:load-source');
          hls.loadSource(sourceMediaUrl);
        });
        hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
          logUrlPlaybackDebug('hls:manifest-parsed');
          const nextQualityOptions: QualityOption[] = hls.levels.map((level, index) => ({
            level: index,
            label: formatQualityLabel(level.height, level.bitrate, `Level ${index + 1}`),
          }));
          setQualityOptions(nextQualityOptions);
          setSelectedQualityLevel(hls.currentLevel);

          const nextAudioOptions: AudioTrackOption[] = hls.audioTracks.map((track, index) => ({
            index,
            label: track.name || track.lang || `Track ${index + 1}`,
          }));
          setAudioTrackOptions(nextAudioOptions);
          setSelectedAudioTrackIndex(Math.max(0, hls.audioTrack));
          if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
            void tryAutoplayUrlVideo(video);
          }
        });
        hls.on(HlsCtor.Events.FRAG_BUFFERED, () => {
          logUrlPlaybackDebug('hls:frag-buffered');
          if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current && video.paused) {
            void tryAutoplayUrlVideo(video);
          }
        });
        hls.on(HlsCtor.Events.FRAG_LOADING, () => {
          logUrlPlaybackDebug('hls:frag-loading');
          if (!urlHasOpenedRef.current) {
            setUrlLoaderVisibility(true, 'Preparing video...');
            return;
          }
          maybeShowUrlBufferingLoader('Buffering video...');
        });
        hls.on(HlsCtor.Events.LEVEL_LOADING, () => {
          logUrlPlaybackDebug('hls:level-loading');
          if (!urlHasOpenedRef.current) {
            setUrlLoaderVisibility(true, 'Preparing video...');
            return;
          }
          maybeShowUrlBufferingLoader('Buffering video...');
        });
        hls.on(HlsCtor.Events.AUDIO_TRACKS_UPDATED, (_event, data) => {
          const nextAudioOptions: AudioTrackOption[] = data.audioTracks.map((track, index) => ({
            index,
            label: track.name || track.lang || `Track ${index + 1}`,
          }));
          setAudioTrackOptions(nextAudioOptions);
        });
        hls.on(HlsCtor.Events.LEVEL_SWITCHED, (_event, data) => {
          setSelectedQualityLevel(data.level);
        });
        hls.on(HlsCtor.Events.AUDIO_TRACK_SWITCHED, (_event, data) => {
          setSelectedAudioTrackIndex(data.id);
        });
        hls.on(HlsCtor.Events.ERROR, (_event, data) => {
          logUrlPlaybackDebug('hls:error', {
            details: data.details,
            fatal: data.fatal,
          });
          if (String(data.details).toLowerCase().includes('buffer')) {
            maybeShowUrlBufferingLoader('Buffering video...');
          }
          if (data.fatal) {
            setErrorText(`HLS error: ${data.details}`);
          }
        });
        return;
      }

      const supportsNativeHls =
        video.canPlayType('application/vnd.apple.mpegurl') ||
        video.canPlayType('application/x-mpegURL');

      if (!supportsNativeHls) {
        setErrorText(`Unable to play this URL (${reason})`);
      }
    };

    const markNativeReady = () => {
      nativeReady = true;
      nativeActivityAtMs = Date.now();
      if (nativeFallbackTimer !== null) {
        window.clearTimeout(nativeFallbackTimer);
        nativeFallbackTimer = null;
      }
      applyNativeAudioTracks();
    };

    const markNativeActivity = () => {
      nativeActivityAtMs = Date.now();
      if (hasNativeResponse()) {
        markNativeReady();
      }
    };

    const handleNativeLoadedMetadata = () => {
      logUrlPlaybackDebug('native:loadedmetadata');
      markNativeReady();
    };

    const handleNativeCanPlay = () => {
      logUrlPlaybackDebug('native:canplay');
      markNativeReady();
    };

    const handleNativeLoadedData = () => {
      logUrlPlaybackDebug('native:loadeddata');
      markNativeActivity();
    };

    const handleNativeProgress = () => {
      logUrlPlaybackDebug('native:progress');
      markNativeActivity();
    };

    const handleNativeError = () => {
      logUrlPlaybackDebug('native:error');
      if (hasNativeResponse()) {
        markNativeActivity();
        return;
      }
      void loadWithHlsFallback('native-error');
    };

    cleanupHlsPlayer();
    clearPlaybackVariantOptions();
    usingNativeAudioTracksRef.current = false;
    if (video.getAttribute('src') !== sourceMediaUrl) {
      video.removeAttribute('src');
      video.src = sourceMediaUrl;
      logUrlPlaybackDebug('native:src-assigned');
      video.load();
      logUrlPlaybackDebug('native:load');
    } else {
      logUrlPlaybackDebug('native:src-preserved');
    }
    video.addEventListener('loadedmetadata', handleNativeLoadedMetadata);
    video.addEventListener('loadeddata', handleNativeLoadedData);
    video.addEventListener('canplay', handleNativeCanPlay);
    video.addEventListener('progress', handleNativeProgress);
    video.addEventListener('error', handleNativeError);
    const scheduleNativeFallbackCheck = () => {
      nativeFallbackTimer = window.setTimeout(() => {
        if (cancelled || nativeReady || hlsFallbackTriggered) return;
        if (hasNativeResponse()) {
          markNativeReady();
          return;
        }
        if (video.networkState === HTMLMediaElement.NETWORK_LOADING) {
          logUrlPlaybackDebug('native:timeout-extended', { reason: 'network-loading' });
          scheduleNativeFallbackCheck();
          return;
        }
        if (Date.now() - nativeActivityAtMs < 1200) {
          logUrlPlaybackDebug('native:timeout-extended');
          scheduleNativeFallbackCheck();
          return;
        }
        if (Date.now() - nativeInitAtMs < 12000) {
          logUrlPlaybackDebug('native:timeout-extended', { reason: 'within-init-window' });
          scheduleNativeFallbackCheck();
          return;
        }
        logUrlPlaybackDebug('native:timeout-fallback');
        void loadWithHlsFallback('native-timeout');
      }, 2000);
    };
    scheduleNativeFallbackCheck();

    return () => {
      cancelled = true;
      if (nativeFallbackTimer !== null) {
        window.clearTimeout(nativeFallbackTimer);
      }
      video.removeEventListener('loadedmetadata', handleNativeLoadedMetadata);
      video.removeEventListener('loadeddata', handleNativeLoadedData);
      video.removeEventListener('canplay', handleNativeCanPlay);
      video.removeEventListener('progress', handleNativeProgress);
      video.removeEventListener('error', handleNativeError);
      cleanupHlsPlayer();
      clearPlaybackVariantOptions();
    };
  }, [clearPlaybackVariantOptions, cleanupHlsPlayer, logUrlPlaybackDebug, maybeShowUrlBufferingLoader, setUrlLoaderVisibility, sourceMediaUrl, sourceType, tryAutoplayUrlVideo]);

  useEffect(() => {
    if (!roomId || sourceType !== 'url' || !sourceMediaUrl) return;
    applyPlaybackToUrlVideo(playbackPositionMs, isPlaybackPaused);
  }, [applyPlaybackToUrlVideo, isPlaybackPaused, playbackPositionMs, roomId, sourceMediaUrl, sourceType]);

  useEffect(() => {
    if (!pendingLocalFileStartupSyncRef.current) return;
    if (!roomId || sourceType !== 'webrtc_file') return;
    const video = localVideoRef.current;
    if (!video) return;

    const emitInitialSync = () => {
      const nextPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
      emitSyncState(video.paused, nextPositionMs);
      pendingLocalFileStartupSyncRef.current = false;
    };

    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      emitInitialSync();
      return;
    }

    const handleReady = () => {
      video.removeEventListener('loadeddata', handleReady);
      video.removeEventListener('canplay', handleReady);
      emitInitialSync();
    };

    video.addEventListener('loadeddata', handleReady);
    video.addEventListener('canplay', handleReady);
    return () => {
      video.removeEventListener('loadeddata', handleReady);
      video.removeEventListener('canplay', handleReady);
    };
  }, [emitSyncState, roomId, sourceType]);

  useEffect(() => {
    if (!pendingUrlStartupSyncRef.current) return;
    if (!roomId || sourceType !== 'url' || !sourceMediaUrl || isPlaybackPaused) return;

    const emitInitialSync = () => {
      emitSyncState(false, Math.max(0, playbackPositionMsRef.current));
      pendingUrlStartupSyncRef.current = false;
    };

    window.setTimeout(emitInitialSync, 0);
  }, [emitSyncState, isPlaybackPaused, roomId, sourceMediaUrl, sourceType]);

  useEffect(() => {
    if (joinDialogOpen || urlDialogOpen || claimDialogOpen || qrDialogOpen) {
      setControlsFabOpen(false);
    }
  }, [claimDialogOpen, joinDialogOpen, qrDialogOpen, urlDialogOpen]);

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
      replaceBrowserUrl('/');
    });

    socket.on('device:registered', () => {
      const inviteToken = getInviteTokenFromUrl();
      if (inviteToken) {
        joinByInviteToken(inviteToken);
      } else {
        registerWaiterIfNeeded();
      }
    });

    socket.on('waiter:registered', (payload?: WaiterRegisteredPayload) => {
      if (!payload?.claimLink) return;
      setWaiterLink(payload.claimLink);
      setStatus('Waiter link is ready');
    });

    socket.on('room:created', (payload?: RoomCreatedPayload) => {
      if (!payload?.roomId || !payload.inviteLink) return;
      setRoomId(payload.roomId);
      setRoomInviteLink(payload.inviteLink);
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
        sourceMediaUrlRef.current === payload.room.source.mediaUrl &&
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
      setRoomId(payload.room.roomId);
      setRoomInviteLink(payload.inviteLink ?? null);
      setSourceType(payload.room.source.sourceType);
      setSourceMediaUrl(payload.room.source.mediaUrl ?? null);
      setSourcePublisherSocketId(payload.room.source.publisherSocketId ?? null);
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

      if (payload.room.source.sourceType === 'url' && payload.room.source.mediaUrl) {
        setUrlToPlay(payload.room.source.mediaUrl);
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
      stopLocalStream();
      resetRoomState();
      replaceBrowserUrl('/');
      enterWaiterMode();
      setStatus('Left room');
    });

    socket.on('room:closed', () => {
      stopLocalStream();
      resetRoomState();
      replaceBrowserUrl('/');
      enterWaiterMode();
      setStatus('Room closed');
    });

    socket.on('room:user_joined', async (payload?: RoomUserJoinedPayload) => {
      if (!payload?.deviceId || !payload.socketId) return;
      if (payload.socketId === socket.id) return;
      webrtcLog('room:user_joined:', payload.socketId, 'localStream=', !!localStreamRef.current);
      if (!localStreamRef.current) return;
      await createOfferToPeer(payload.socketId);
    });

    socket.on('room:user_left', (payload?: RoomUserLeftPayload) => {
      if (!payload?.socketId) return;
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
        const nextPositionMs = Math.max(
          0,
          Math.round(video.currentTime * 1000),
        );
        if (video.paused) {
          setIsPlaybackPaused(true);
          setPlaybackAnchorStartedAtMs(null);
          setPlaybackAnchorPositionMs(null);
        } else {
          const now = Date.now();
          setIsPlaybackPaused(false);
          setPlaybackAnchorStartedAtMs(now);
          setPlaybackAnchorPositionMs(nextPositionMs);
        }
        setPlaybackPositionMs(nextPositionMs);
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
      if (!payload?.source || !payload.playback) return;
      if (payload.source.sourceType === 'url') {
        stopLocalStream();
      }
      const preserveLocalUrlStartupAutoplay =
        pendingUrlAutoplayRef.current &&
        sourceTypeRef.current === 'url' &&
        sourceMediaUrlRef.current != null &&
        sourceMediaUrlRef.current === payload.source.mediaUrl &&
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
      setSourceType(payload.source.sourceType);
      setSourceMediaUrl(payload.source.mediaUrl ?? null);
      setSourcePublisherSocketId(payload.source.publisherSocketId ?? null);
      if (payload.source.sourceType === 'webrtc_camera') {
        setPlaybackDurationMs(0);
      } else {
        updatePlaybackDuration(payload.source.durationMs, true);
      }
      applyPlaybackSnapshot(payload.playback);

      if (payload.source.sourceType === 'url' && payload.source.mediaUrl) {
        setUrlToPlay(payload.source.mediaUrl);
        applyPlaybackToUrlVideo(payload.playback.positionMs, payload.playback.paused);
      }

      if (payload.source.sourceType === 'webrtc_file' && localVideoRef.current) {
        const currentSocketId = socket.id;
        if (!payload.source.publisherSocketId || payload.source.publisherSocketId !== currentSocketId) {
          return;
        }
        try {
          localVideoRef.current.currentTime = Math.max(
            0,
            payload.playback.positionMs / 1000,
          );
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
        replaceBrowserUrl('/');
        enterWaiterMode();
        setStatus('Room not found');
      }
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
  // Keep socket lifecycle stable for the entire component lifetime.
  // Recreating this effect on state updates can stop active local streams.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <ThemeProvider theme={lightTheme}>
      <Box sx={{ minHeight: '100vh', bgcolor: '#000' }}>
      <AppBar
        position="fixed"
        color="transparent"
        elevation={0}
        sx={{
          display: isMobileClient ? 'none' : 'flex',
          bgcolor: 'rgba(0, 0, 0, 0.45)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          boxShadow: 'none',
          border: 'none',
          zIndex: 1302,
          transform: showPlayer && !isMobileClient && !topChromeVisible ? 'translateY(-120%)' : 'translateY(0)',
          transition: 'transform 220ms ease',
        }}
      >
        <Toolbar sx={{ width: '100%', minHeight: '56px !important', gap: 1, overflowX: 'auto', flexWrap: 'nowrap' }}>
          <Chip size="small" label={connected ? 'Connected' : 'Disconnected'} color={connected ? 'success' : 'error'} />
          <Chip size="small" label={headerStatus} color={roomId ? 'primary' : 'default'} variant={roomId ? 'filled' : 'outlined'} />
          <Chip size="small" label={`device: ${deviceType}`} variant="outlined" />
          <Chip size="small" label={`id: ...${deviceId.slice(-8)}`} variant="outlined" />
          {sourceType && <Chip size="small" color="secondary" label={`source: ${sourceType}`} />}
          {roomId && <Chip size="small" label={`room: ${roomId}`} variant="outlined" />}
          <Box sx={{ flexGrow: 1 }} />
          <TextField
            size="small"
            label="Display name"
            value={userName}
            onChange={(event) => setUserName(event.target.value)}
            sx={{ minWidth: 180 }}
          />
        </Toolbar>
      </AppBar>

      <Container
        maxWidth={false}
        sx={{
          py: 0,
          px: { xs: 2, md: 3 },
          minHeight: '100vh',
        }}
      >
        <Stack spacing={2.5} sx={{ minHeight: '100%' }}>
          {!showPlayer && (
            <Box
              sx={{
                minHeight: '100vh',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Stack
                spacing={2}
                alignItems="center"
                sx={{
                  width: 'fit-content',
                  maxWidth: 'min(100%, 420px)',
                  mx: 'auto',
                  px: { xs: 1.5, md: 2 },
                  py: { xs: 1.5, md: 2 },
                  borderRadius: 1,
                  bgcolor: '#ffffff',
                  color: '#111827',
                  boxShadow: '0 32px 80px rgba(0,0,0,0.45)',
                }}
              >
                <Typography variant="h5" fontWeight={700} textAlign="center" color="inherit">
                  {qrTitle}
                </Typography>
                <Typography variant="body2" textAlign="center" sx={{ color: 'rgba(17, 24, 39, 0.72)' }}>
                  {qrHint}
                </Typography>
                {qrImageSrc && (
                  <Box
                    component="img"
                    src={qrImageSrc}
                    alt="QR code"
                    sx={{
                      width: { xs: 260, md: 360 },
                      height: 'auto',
                      borderRadius: 0.5,
                      bgcolor: '#fff',
                      p: 0.5,
                    }}
                  />
                )}
                <Button
                  variant="outlined"
                  onClick={() => void copyText(qrLink)}
                  sx={{ color: '#111827', borderColor: 'rgba(17, 24, 39, 0.2)' }}
                >
                  Copy link
                </Button>
              </Stack>
            </Box>
          )}

          <video
            ref={localVideoRef}
            playsInline
            muted
            autoPlay
            preload="auto"
            onLoadedMetadata={(event) => {
              const nextMs = Number.isFinite(event.currentTarget.duration)
                ? Math.max(0, event.currentTarget.duration * 1000)
                : 0;
              updatePlaybackDuration(nextMs, true);
            }}
            onDurationChange={(event) => {
              const nextMs = Number.isFinite(event.currentTarget.duration)
                ? Math.max(0, event.currentTarget.duration * 1000)
                : 0;
              updatePlaybackDuration(nextMs, true);
            }}
            style={{
              position: 'fixed',
              width: 1,
              height: 1,
              right: 0,
              bottom: 0,
              opacity: 0,
              pointerEvents: 'none',
            }}
          />
        </Stack>
      </Container>
      {showPlayer && (
        <Box
          ref={playerShellRef}
          sx={{ position: 'fixed', inset: 0, bgcolor: '#000', zIndex: 1201 }}
        >
          <Box
            sx={{ position: 'absolute', inset: 0 }}
          >
            {sourceType === 'url' && (
              <Box
                component="video"
                ref={urlVideoRef}
                muted={safariUrlAutoplayMuted || isMobileClient || isMuted}
                playsInline
                autoPlay={urlAutoplayOnMount}
                preload="auto"
                onClick={() => {
                  logUrlPlaybackDebug('video:event:click');
                  handlePlayerSurfaceTap();
                }}
                onLoadedMetadata={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:loadedmetadata');
                  const nextMs = Number.isFinite(event.currentTarget.duration)
                    ? Math.max(0, event.currentTarget.duration * 1000)
                    : 0;
                  updatePlaybackDuration(nextMs, true);
                  if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
                    void tryAutoplayUrlVideo(event.currentTarget);
                  }
                }}
                onDurationChange={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  const nextMs = Number.isFinite(event.currentTarget.duration)
                    ? Math.max(0, event.currentTarget.duration * 1000)
                    : 0;
                  updatePlaybackDuration(nextMs, true);
                }}
                onLoadedData={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:loadeddata');
                  urlHasOpenedRef.current = true;
                  if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
                    void tryAutoplayUrlVideo(event.currentTarget);
                  }
                }}
                onCanPlay={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:canplay');
                  if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
                    void tryAutoplayUrlVideo(event.currentTarget);
                  }
                }}
                onPlaying={() => {
                  logUrlPlaybackDebug('video:event:playing');
                  pendingUrlAutoplayRef.current = false;
                  setUrlAutoplayOnMount(false);
                  hideUrlLoaderIfPlaybackAlive();
                }}
                onWaiting={() => {
                  logUrlPlaybackDebug('video:event:waiting');
                  maybeShowUrlBufferingLoader();
                }}
                onStalled={() => {
                  logUrlPlaybackDebug('video:event:stalled');
                  maybeShowUrlBufferingLoader();
                }}
                onSeeking={() => {
                  logUrlPlaybackDebug('video:event:seeking');
                  if (!isPlaybackPausedRef.current) {
                    setUrlLoaderVisibility(true, 'Buffering video...', 120);
                  }
                }}
                onSeeked={() => {
                  logUrlPlaybackDebug('video:event:seeked');
                  hideUrlLoaderIfPlaybackAlive();
                }}
                onPause={() => {
                  logUrlPlaybackDebug('video:event:pause');
                }}
                onProgress={() => {
                  logUrlPlaybackDebug('video:event:progress');
                }}
                onTimeUpdate={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:timeupdate');
                  const video = event.currentTarget;
                  const nextPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
                  playbackPositionMsRef.current = nextPositionMs;
                  renderPlaybackUi(nextPositionMs);
                  const nextDurationMs = Number.isFinite(video.duration)
                    ? Math.max(0, Math.round(video.duration * 1000))
                    : 0;
                  updatePlaybackDuration(nextDurationMs, true);
                  hideUrlLoaderIfPlaybackAlive();
                }}
                sx={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  bgcolor: '#000',
                  filter: `brightness(${playerBrightness})`,
                  cursor: canTogglePlayback ? 'pointer' : 'default',
                }}
              />
            )}
            {sourceType === 'url' && (
              <Box
                ref={urlLoaderOverlayRef}
                sx={{
                  position: 'absolute',
                  inset: 0,
                  display: 'none',
                  alignItems: 'center',
                  justifyContent: 'center',
                  bgcolor: 'rgba(0, 0, 0, 0.42)',
                  transition: 'opacity 160ms ease',
                  zIndex: 2,
                }}
              >
                <Paper
                  elevation={4}
                  sx={{
                    px: 2.5,
                    py: 1.5,
                    minWidth: 220,
                    bgcolor: 'rgba(17, 24, 39, 0.92)',
                    color: '#fff',
                    textAlign: 'center',
                  }}
                >
                  <Stack spacing={1} alignItems="center">
                    <CircularProgress size={26} thickness={4.4} sx={{ color: '#fff' }} />
                    <Typography ref={urlLoaderLabelRef} variant="body2">
                      Preparing video...
                    </Typography>
                  </Stack>
                </Paper>
              </Box>
            )}
            {sourceType === 'url' && safariUrlAutoplayMuted && !safariUrlSoundUnlockedRef.current && (
              <Paper
                elevation={3}
                sx={{
                  position: 'absolute',
                  left: '50%',
                  bottom: 24,
                  transform: 'translateX(-50%)',
                  px: 2,
                  py: 1,
                  bgcolor: 'rgba(17, 24, 39, 0.82)',
                  color: '#fff',
                  pointerEvents: 'none',
                  zIndex: 3,
                }}
              >
                <Typography variant="body2">
                  Safari started muted. Tap video to enable sound.
                </Typography>
              </Paper>
            )}
            {sourceType !== 'url' && localPreviewStream && (
              <FullscreenStreamVideo
                stream={localPreviewStream}
                muted={isMobileClient || isMuted}
                volume={playbackVolume}
                brightness={playerBrightness}
                videoRef={streamVideoRef}
                onClick={handlePlayerSurfaceTap}
              />
            )}
            {sourceType !== 'url' && !localPreviewStream && activeRemoteStream && (
              <FullscreenStreamVideo
                stream={activeRemoteStream}
                muted={isMobileClient || isMuted}
                volume={playbackVolume}
                brightness={playerBrightness}
                videoRef={streamVideoRef}
                onClick={handlePlayerSurfaceTap}
              />
            )}
            {sourceType !== 'url' && !localPreviewStream && !activeRemoteStream && (
              <Stack
                sx={{ width: '100%', height: '100%' }}
                alignItems="center"
                justifyContent="center"
              >
                <Alert severity="info">Waiting for WebRTC stream...</Alert>
              </Stack>
            )}
            {brightnessOsdText && (
              <Paper
                elevation={0}
                sx={{
                  position: 'fixed',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  px: 2,
                  py: 1,
                  borderRadius: 999,
                  bgcolor: 'rgba(0, 0, 0, 0.62)',
                  color: '#fff',
                  backdropFilter: 'blur(12px)',
                  WebkitBackdropFilter: 'blur(12px)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  zIndex: 1308,
                  pointerEvents: 'none',
                }}
              >
                <Typography variant="body2" fontWeight={700}>
                  {brightnessOsdText}
                </Typography>
              </Paper>
            )}
          </Box>
          {!isMobileClient && (
            <>
              <Box
                sx={{ position: 'fixed', top: 0, left: 0, right: 0, height: 28, zIndex: 1304 }}
                onMouseEnter={() => setTopChromeVisible(true)}
                onMouseLeave={() => setTopChromeVisible(false)}
              />
              <Box
                sx={{ position: 'fixed', bottom: 0, left: 0, right: 0, height: 132, zIndex: 1304 }}
                onMouseEnter={showBottomChrome}
                onMouseLeave={hideBottomChrome}
              />
            </>
          )}
          <Box
            sx={{
              position: 'fixed',
              left: 90,
              right: 90,
              bottom: 16,
              zIndex: 1305,
              transform: bottomChromeVisible ? 'translateY(4px)' : 'translateY(130%)',
              transition: 'transform 220ms ease',
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseEnter={showBottomChrome}
            onMouseLeave={hideBottomChrome}
          >
            {renderQrSideFab(true)}
            {renderControlsSpeedDial(true)}
            
            <Paper
              elevation={0}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              sx={{
                px: 1.5,
                py: 1.2,
                borderRadius: 999,
                bgcolor: 'rgba(0, 0, 0, 0.55)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
              }}
            >
              <Stack direction="row" gap={4} alignItems="center">
                <Fab
                  size="small"
                  color="primary"
                  disabled={!canTransport}
                  onClick={() =>
                    emitPlaybackAction(
                      isPlaybackPaused ? 'play' : 'pause',
                      getLivePlaybackPositionMs(),
                    )
                  }
                >
                  {isPlaybackPaused ? <PlayArrowIcon /> : <PauseIcon />}
                </Fab>
                <Box flex={1} gap={2} display="flex" alignItems="center" sx={{ flexGrow: 1 }}>
                  <Box
                    component="input"
                    type="range"
                    ref={playbackSliderRef}
                    min={0}
                    max={sliderMaxSeconds}
                    defaultValue={Math.max(0, Math.min(sliderMaxSeconds, Math.round(playbackPositionMs / 1000)))}
                    disabled={!canTransport}
                    onPointerDown={() => {
                      isSliderDraggingRef.current = true;
                    }}
                    onPointerUp={(event: React.PointerEvent<HTMLInputElement>) => {
                      isSliderDraggingRef.current = false;
                      const nextMs = Math.max(0, Number(event.currentTarget.value || '0') * 1000);
                      playbackPositionMsRef.current = nextMs;
                      setPlaybackPositionMs(nextMs);
                      renderPlaybackUi(nextMs);
                      emitPlaybackAction('seek', nextMs);
                    }}
                    onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                      isSliderDraggingRef.current = true;
                      const nextMs = Math.max(0, Number(event.currentTarget.value || '0') * 1000);
                      renderPlaybackUi(nextMs);
                    }}
                    onBlur={(event: React.FocusEvent<HTMLInputElement>) => {
                      if (!isSliderDraggingRef.current) return;
                      isSliderDraggingRef.current = false;
                      const nextMs = Math.max(0, Number(event.currentTarget.value || '0') * 1000);
                      playbackPositionMsRef.current = nextMs;
                      setPlaybackPositionMs(nextMs);
                      renderPlaybackUi(nextMs);
                      emitPlaybackAction('seek', nextMs);
                    }}
                    sx={{
                      width: '100%',
                      accentColor: '#1976d2',
                      cursor: canTransport ? 'pointer' : 'not-allowed',
                    }}
                  />
                </Box>
                <Typography ref={playbackLabelRef} variant="body2" sx={{ minWidth: 128, textAlign: 'center' }}>
                  {playbackLabel}
                </Typography>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1,
                    '&:hover .volume-slider-wrap': {
                      width: 112,
                      opacity: 1,
                      ml: 0.5,
                    },
                  }}
                >
                  <Fab
                    size="small"
                    color="primary"
                    onClick={togglePlaybackMute}
                  >
                    {isMuted ? <VolumeOffIcon /> : <VolumeUpIcon />}
                  </Fab>
                  <Box
                    className="volume-slider-wrap"
                    sx={{
                      width: 0,
                      opacity: 0,
                      overflow: 'hidden',
                      transition: 'width 220ms ease, opacity 220ms ease, margin-left 220ms ease',
                    }}
                  >
                    <Box
                      component="input"
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(playbackVolume * 100)}
                      onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                        applyPlaybackVolume(Number(event.currentTarget.value || '0') / 100);
                      }}
                      sx={{
                        width: 112,
                        accentColor: '#90caf9',
                        cursor: 'pointer',
                      }}
                    />
                  </Box>
                </Box>
                {hasQualitySelector && (
                  <Fab
                    size="small"
                    color="primary"
                    onClick={(event) => setQualityMenuAnchor(event.currentTarget)}
                  >
                    <HighQualityIcon />
                  </Fab>
                )}
                {hasAudioSelector && (
                  <Fab
                    size="small"
                    color="primary"
                    onClick={(event) => setAudioMenuAnchor(event.currentTarget)}
                  >
                    <AudiotrackIcon />
                  </Fab>
                )}
                <Fab
                  size="small"
                  color="primary"
                  onClick={() => {
                    void togglePlayerFullscreen();
                  }}
                >
                  {isPlayerFullscreen ? <FullscreenExitIcon /> : <FitScreen />}
                </Fab>
              </Stack>
            </Paper>
          </Box>
        </Box>
      )}
      <input ref={fileInputRef} hidden type="file" accept="video/*" onChange={onPickVideoFile} />
      <Backdrop
        open={controlsFabOpen}
        sx={{
          zIndex: 1200,
          pointerEvents: 'none',
          backgroundColor: 'rgba(15, 23, 42, 0.42)',
          backdropFilter: 'blur(9px)',
          WebkitBackdropFilter: 'blur(9px)',
          transition: 'opacity 260ms ease',
        }}
      />
      <Menu
        anchorEl={qualityMenuAnchor}
        open={Boolean(qualityMenuAnchor)}
        onClose={closeQualityMenu}
      >
        <MenuItem
          selected={selectedQualityLevel === -1}
          onClick={() => onSelectQualityLevel(-1)}
        >
          Auto
        </MenuItem>
        {qualityOptions.map((option) => (
          <MenuItem
            key={`quality-${option.level}`}
            selected={selectedQualityLevel === option.level}
            onClick={() => onSelectQualityLevel(option.level)}
          >
            {option.label}
          </MenuItem>
        ))}
      </Menu>
      <Menu
        anchorEl={audioMenuAnchor}
        open={Boolean(audioMenuAnchor)}
        onClose={closeAudioMenu}
      >
        {audioTrackOptions.map((option) => (
          <MenuItem
            key={`audio-${option.index}`}
            selected={selectedAudioTrackIndex === option.index}
            onClick={() => onSelectAudioTrack(option.index)}
          >
            {option.label}
          </MenuItem>
        ))}
      </Menu>
      {!showPlayer && renderControlsSpeedDial()}
      <Dialog
        open={joinDialogOpen}
        onClose={() => {
          setJoinDialogOpen(false);
          closeControlsFab();
        }}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Join room</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            fullWidth
            size="small"
            label="Invite token"
            value={joinTokenInput}
            onChange={(event) => setJoinTokenInput(event.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setJoinDialogOpen(false);
              closeControlsFab();
            }}
          >
            Cancel
          </Button>
          <Button variant="contained" onClick={handleJoinFromDialog}>
            Join
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={urlDialogOpen}
        onClose={() => {
          setUrlDialogOpen(false);
          closeControlsFab();
        }}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Open URL</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            fullWidth
            size="small"
            label="Video URL (mp4/m3u/m3u8)"
            value={urlToPlay}
            onChange={(event) => setUrlToPlay(event.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setUrlDialogOpen(false);
              closeControlsFab();
            }}
          >
            Cancel
          </Button>
          <Button variant="contained" onClick={handleOpenUrlFromDialog}>
            Open
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={claimDialogOpen}
        onClose={() => {
          setClaimDialogOpen(false);
          closeControlsFab();
        }}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Claim user</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            fullWidth
            size="small"
            label="Waiter token"
            value={claimTokenInput}
            onChange={(event) => setClaimTokenInput(event.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setClaimDialogOpen(false);
              closeControlsFab();
            }}
          >
            Cancel
          </Button>
          <Button variant="contained" onClick={handleClaimFromDialog}>
            Claim
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={qrDialogOpen}
        onClose={() => {
          setQrDialogOpen(false);
          closeControlsFab();
        }}
        fullWidth
        maxWidth="sm"
        PaperProps={{
          sx: {
            bgcolor: '#ffffff',
            color: '#111827',
            borderRadius: 1,
          },
        }}
      >
        <DialogTitle sx={{ textAlign: 'center', color: 'inherit' }}>{qrTitle}</DialogTitle>
        <DialogContent>
          <Stack spacing={1} alignItems="center">
            {qrImageSrc && (
              <Box
                component="img"
                src={qrImageSrc}
                alt="QR code"
                sx={{
                  width: { xs: 280, md: 420 },
                  height: 'auto',
                  borderRadius: 0.5,
                  bgcolor: '#fff',
                  p: 0.5,
                }}
              />
            )}
            <Typography variant="body2" textAlign="center" sx={{ color: 'rgba(17, 24, 39, 0.72)' }}>
              {qrHint}
            </Typography>
            <Button
              variant="outlined"
              onClick={() => void copyText(qrLink)}
              sx={{ color: '#111827', borderColor: 'rgba(17, 24, 39, 0.2)' }}
            >
              Copy link
            </Button>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setQrDialogOpen(false);
              closeControlsFab();
            }}
            sx={{ color: '#111827' }}
          >
            Close
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={scannerDialogOpen}
        onClose={() => {
          stopScanner();
          setScannerDialogOpen(false);
          closeControlsFab();
        }}
        TransitionProps={{
          onEntered: () => {
            void startScanner(scannerMode);
          },
        }}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>
          {scannerMode === 'claim' ? 'Scan waiter QR' : 'Scan invite QR'}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }} alignItems="center">
            <Box
              id={SCANNER_REGION_ID}
              ref={scannerRegionRef}
              sx={{
                width: '100%',
                maxWidth: 420,
                minHeight: 320,
                borderRadius: 2,
                overflow: 'hidden',
                bgcolor: '#000',
                '& video': {
                  width: '100% !important',
                  height: 'auto !important',
                  display: 'block',
                  borderRadius: 2,
                },
                '& canvas': {
                  display: 'none !important',
                },
                '& img': {
                  display: 'none !important',
                },
              }}
            />
            {scannerLoading && (
              <Stack direction="row" spacing={1} alignItems="center">
                <CircularProgress size={16} />
                <Typography variant="caption" color="text.secondary">
                  Starting scanner...
                </Typography>
              </Stack>
            )}
            <Stack
              spacing={1}
              sx={{
                width: '100%',
                maxWidth: 420,
                px: 0.5,
              }}
            >
              <Typography variant="overline" color="text.secondary">
                Scanner status
              </Typography>
              <Typography variant="body2">
                {scannerStatusText}
              </Typography>
              <Typography variant="overline" color="text.secondary">
                Last decoded text
              </Typography>
              <Paper
                variant="outlined"
                sx={{
                  p: 1.25,
                  bgcolor: 'rgba(255,255,255,0.04)',
                  borderColor: 'rgba(255,255,255,0.12)',
                  overflowWrap: 'anywhere',
                }}
              >
                <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                  {scannerLastDecodedText ?? 'Nothing decoded yet.'}
                </Typography>
              </Paper>
            </Stack>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              stopScanner();
              setScannerDialogOpen(false);
              closeControlsFab();
            }}
          >
            Close
          </Button>
        </DialogActions>
      </Dialog>
      <Snackbar
        open={Boolean(copiedMessage)}
        autoHideDuration={3000}
        onClose={() => setCopiedMessage(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={() => setCopiedMessage(null)} severity="success" variant="filled" sx={{ width: '100%' }}>
          {copiedMessage}
        </Alert>
      </Snackbar>
      <Snackbar
        open={Boolean(scannerError)}
        autoHideDuration={4000}
        onClose={() => setScannerError(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setScannerError(null)}
          severity="warning"
          variant="filled"
          sx={{ width: '100%' }}
        >
          {scannerError}
        </Alert>
      </Snackbar>
      <Snackbar
        open={Boolean(errorText)}
        autoHideDuration={4500}
        onClose={() => setErrorText(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setErrorText(null)}
          severity="error"
          variant="filled"
          sx={{ width: '100%' }}
        >
          {errorText}
        </Alert>
      </Snackbar>
      </Box>
    </ThemeProvider>
  );
};

export default App;
