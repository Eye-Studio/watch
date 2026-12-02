import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { DialogContext } from 'avrora';
import {
  AppBar,
  Badge,
  Box,
  Button,
  Container,
  IconButton,
  Paper,
  Stack,
  Toolbar,
  Typography,
} from '@mui/material';
import Brightness6Icon from '@mui/icons-material/Brightness6';
import TonalityIcon from '@mui/icons-material/Tonality';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import AccountCircleRoundedIcon from '@mui/icons-material/AccountCircleRounded';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import QrCodeScannerRoundedIcon from '@mui/icons-material/QrCodeScannerRounded';
import MovieRoundedIcon from '@mui/icons-material/MovieRounded';
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded';
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded';
import VolumeOffRoundedIcon from '@mui/icons-material/VolumeOffRounded';
import PictureInPictureAltRoundedIcon from '@mui/icons-material/PictureInPictureAltRounded';
import { ThemeProvider } from '@mui/material/styles';
import type { Socket } from 'socket.io-client';
import { withRuntimeBase, withoutRuntimeBase } from './runtimeBase';
import { FullscreenStreamVideo } from './components/FullscreenStreamVideo';
import { AppOverlays } from './components/AppOverlays';
import { PlayerBottomChrome } from './components/PlayerBottomChrome';
import { ControlsSpeedDial } from './components/PlayerSideActions';
import { useQrScanner } from './hooks/useQrScanner';
import { useLocalMediaPublishing } from './hooks/useLocalMediaPublishing';
import { useRoomActions } from './hooks/useRoomActions';
import { useSocketLifecycle } from './hooks/useSocketLifecycle';
import { useUrlPlayback } from './hooks/useUrlPlayback';
import {
  admitPreparedParityOrigin,
  HlsSegmentStore,
  selectMovieOrigin,
  type HlsPeerTransport,
} from './media/p2pHls';
import { p2pLog } from './media/p2pDebug';
import {
  effectiveUrlMediaUrl,
  playbackMediaCacheEpoch,
  type PreparedPlaybackDescriptor,
} from './media/preparedPlayback';
import {
  createPreparedSplitReadyEpoch,
  preparedOrdinalBlockSizeFromEpoch,
  resolvePreparedOrdinalOrigin,
  resolvePreparedSplitFlagMatrix,
} from './media/preparedOrdinalOwnership';
import { isPreparedOriginPackageSegment } from './media/preparedOriginRange';
import {
  createPreparedParityHealthSnapshot,
  notePreparedParityMutualReady,
  notePreparedParityRemoteReadyCleared,
  resetPreparedParityHealth,
  shouldBlockPreparedClassicSeedFallthrough,
  shouldUsePreparedPostMutualLocalDirect,
  type PreparedParityHealthSnapshot,
} from './media/preparedParityHealth';
import {
  buildUrlDurationAdvisorySync,
  resolvePlaybackAnchor,
  shouldHoldUrlSeek,
  type PendingUrlSeek,
} from './media/urlPlaybackSync';
import { type PeerSegmentTransport } from './conference/p2pSegmentTransport';
import { useUrlLoader } from './hooks/useUrlLoader';
import { useWebRtcPeers } from './hooks/useWebRtcPeers';
import { WatchLoader } from './components/WatchLoader';
import { WatchBrand } from './components/WatchBrand';
import { WatchHome } from './components/WatchHome';
import { useAppUiStore } from './stores/useAppUiStore';
import { lightTheme } from './theme/watchTheme';
import type {
  RoomMember,
  RoomQueueItem,
  SourceType,
} from './types/watch';
import {
  appBackdropGradient,
  formatPlaybackClock,
  getDeviceId,
  guessDeviceType,
  isSafariBrowser,
  normalizeDurationMs,
  webrtcLog,
} from './utils/watch';
import { AuthProfileDialog, currentDeviceMetadata, DeviceIcon, type Device, type WatchUser } from './components/AuthProfileDialog';
import { useParticipantMedia } from './hooks/useParticipantMedia';
import { ParticipantAudio, ParticipantStrip } from './components/ParticipantStrip';
import { RoomReactions, type FlyingReaction } from './components/RoomReactions';
import { RoomParticipantsDialog } from './components/RoomParticipantsDialog';
import { GlassConfirmDialog, type ConfirmationRequest } from './components/GlassConfirmDialog';
import { isStandalonePwa, MOBILE_ROOM_VIEW_KEY, parseMobileRoomViewPreferences, type MobileRoomViewMode } from './utils/mobileViewMode';

interface FullscreenElementLike extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface FullscreenDocumentLike extends Document {
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenElement?: Element | null;
}

interface WebProps {
  setCurrentPath: (path: string) => void;
}

type DiscoveryRoom = {
  roomId: string;
  inviteToken?: string;
  ownerDisplayName?: string;
  relationship: 'mine' | 'friend' | 'following' | 'visited';
  sourceType?: SourceType;
  onlineMembers: number;
  currentDevicePresent?: boolean;
  previewUrl?: string | null;
  durationMs?: number;
  playback?: {
    positionMs: number;
    paused: boolean;
    anchorStartedAtMs?: number | null;
    anchorPositionMs?: number | null;
    updatedAt: number;
  };
  closingAt?: number | null;
};

const getDiscoveryPlaybackPosition = (room: DiscoveryRoom, now: number) => {
  const playback = room.playback;
  if (!playback) return 0;
  const base = playback.anchorPositionMs ?? playback.positionMs ?? 0;
  const position = playback.paused || !playback.anchorStartedAtMs
    ? playback.positionMs ?? base
    : base + Math.max(0, now - playback.anchorStartedAtMs);
  return Math.min(Math.max(0, position), Math.max(0, room.durationMs ?? position));
};


/** Lab A/B limbs — ORDINAL_BLOCK / BLOCK_6 enable contiguous ownership without arming suspension. */
const {
  fixedSeed: PREPARED_FIXED_SEED_ENABLED,
  ordinalBlock: PREPARED_ORDINAL_BLOCK_ENABLED,
  ordinalBlockShort: PREPARED_ORDINAL_BLOCK_6_ENABLED,
  splitEnabled: PREPARED_SPLIT_ENABLED,
} = resolvePreparedSplitFlagMatrix();

const VIEWER_PREFERENCES_KEY = 'watch:viewer-preferences:v1';

const loadViewerPreferences = () => {
  try {
    const value = JSON.parse(localStorage.getItem(VIEWER_PREFERENCES_KEY) || '{}') as Partial<{
      participantsVisible: boolean;
      participantsMutedForMe: boolean;
      showOtherReactions: boolean;
      largeParticipantTiles: boolean;
    }>;
    return {
      participantsVisible: value.participantsVisible === true,
      participantsMutedForMe: value.participantsMutedForMe === true,
      showOtherReactions: value.showOtherReactions !== false,
      largeParticipantTiles: value.largeParticipantTiles === true,
    };
  } catch {
    return { participantsVisible: false, participantsMutedForMe: false, showOtherReactions: true, largeParticipantTiles: false };
  }
};

const Web: React.FC<WebProps> = ({ setCurrentPath }) => {
  const initialViewerPreferences = useMemo(loadViewerPreferences, []);
  const socketRef = useRef<Socket | null>(null);
  const socketReadyRef = useRef(false);
  const localStreamRef = useRef<MediaStream | null>(null);
  const roomIdRef = useRef<string | null>(null);
  const sourceTypeRef = useRef<SourceType | null>(null);
  const sourceMediaUrlRef = useRef<string | null>(null);
  const preparedPlaybackRef = useRef<PreparedPlaybackDescriptor | null>(null);
  const urlPlaybackMediaUrlRef = useRef<string | null>(null);
  const sourcePublisherSocketIdRef = useRef<string | null>(null);
  const participantSegmentTransportRef = useRef<PeerSegmentTransport | null>(null);
  const roomPeerStartupRef = useRef<{ roomId: string; seed: boolean } | null>(null);
  const sourceSeedRef = useRef<{ epoch: string; direct: boolean } | null>(null);
  const activeMovieSeedRef = useRef<string | undefined>(undefined);
  const peerDiscoveryRef = useRef({ epoch: '', deadline: 0 });
  const hlsSegmentStoreRef = useRef(new HlsSegmentStore({
    retentionSeconds: 115,
    fixedSeedSharedPrefetch: PREPARED_FIXED_SEED_ENABLED,
  }));
  const hlsPeerCursorRef = useRef(0);
  const hlsRecipeUrlRef = useRef<string | null>(null);
  /** Opaque prepared ordinal-split ready epoch for the current source snapshot. */
  const preparedSplitEpochRef = useRef<string | null>(null);
  /** Local authenticated manifest validation + recipe register completed for epoch. */
  const preparedSplitLocalReadyRef = useRef(false);
  const preparedSplitEnabledRef = useRef(false);
  const preparedLeaseRef = useRef({ key: '', abort: new AbortController() });
  /** Latch: mutual prepared ready seen for current map/revision/room scope. */
  const preparedParityHealthRef = useRef<PreparedParityHealthSnapshot>(createPreparedParityHealthSnapshot());
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const urlVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamVideoRef = useRef<HTMLVideoElement | null>(null);
  const participantPipVideoRef = useRef<HTMLVideoElement | null>(null);
  const participantSpeakerVideoRef = useRef<HTMLVideoElement | null>(null);
  const participantSelfVideoRef = useRef<HTMLVideoElement | null>(null);
  const participantPipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const consumedJoinMediaUrlRef = useRef<string | null>(null);
  const pendingJoinTokenRef = useRef<string | null>(null);
  const availableRoomsRequestRef = useRef(0);
  const socketAuthUserIdRef = useRef<string | null>(null);

  const deviceId = useMemo(() => getDeviceId(), []);
  const deviceType = useMemo(() => guessDeviceType(), []);
  const isSafariClient = useMemo(() => isSafariBrowser(), []);
  const isMobileClient = deviceType === 'phone';
  const isMobileViewModeClient = useMemo(() => deviceType === 'phone' || deviceType === 'tablet' || isStandalonePwa(), [deviceType]);
  const canScanQr = deviceType === 'phone' || deviceType === 'tablet';
  const initialUserName = useMemo(() => `${deviceType}-${deviceId.slice(-4)}`, [deviceId, deviceType]);
  const hlsPeerTransport = useMemo<HlsPeerTransport>(() => {
    const requestFromRoom = async (
      request: Parameters<HlsPeerTransport['requestSegment']>[0],
      signal: AbortSignal,
      onPending?: () => void,
      recover = false,
    ) => {
      const role = roomPeerStartupRef.current;
      const epoch = peerDiscoveryRef.current;
      if (!role || (sourceSeedRef.current?.direct && !recover) || !epoch.epoch) {
        throw new Error('No compatible HLS peer is available');
      }
      const sourceBootstrap = request.key.endsWith('|hls-playlist-v1') || request.key.endsWith('|mp4meta-v1');
      const requestDeadline = performance.now() + 6_000;
      if (!epoch.deadline) epoch.deadline = performance.now() + 1_500;
      const handshakeDeadline = sourceBootstrap
        ? Math.min(requestDeadline, performance.now() + 4_000)
        : recover ? performance.now() + 1_500 : epoch.deadline;
      const isCurrent = () => !signal.aborted && peerDiscoveryRef.current === epoch;
      const hasCompatiblePeer = () => Boolean(participantSegmentTransportRef.current?.availablePeers().length);
      while (!hasCompatiblePeer() && isCurrent() && performance.now() < handshakeDeadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
      if (!isCurrent() || !hasCompatiblePeer()) throw new Error('No compatible HLS peer is available');
      const cursor = hlsPeerCursorRef.current;
      hlsPeerCursorRef.current = (hlsPeerCursorRef.current + 1) % Number.MAX_SAFE_INTEGER;
      for (const retryDelay of sourceBootstrap ? [0, 200, 450, 900] : [0]) {
        if (retryDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, retryDelay));
        if (!isCurrent() || performance.now() >= requestDeadline) break;
        const transport = participantSegmentTransportRef.current;
        if (!transport) break;
        try {
          return await transport.requestFromPeers(request.key, {
            signal,
            cursor,
            discoveryDeadline: requestDeadline,
            onPending,
            cacheOnly: sourceBootstrap,
          });
        } catch (error) {
          if (!sourceBootstrap || !isCurrent()) throw error;
        }
      }
      throw new Error('No compatible HLS peer is available');
    };
    const classicCooperativeOwner = () => {
      const local = socketRef.current?.id;
      const transport = participantSegmentTransportRef.current;
      if (!local || !transport || !roomPeerStartupRef.current || !peerDiscoveryRef.current.epoch) return null;
      const owner = selectMovieOrigin(local, transport.availableCooperativePeers(), activeMovieSeedRef.current);
      return owner ? { owner, local, transport } : null;
    };
    const preparedCooperativeOwner = (ordinal: number, requestUrl?: string) => {
      if (!preparedSplitEnabledRef.current || !preparedSplitLocalReadyRef.current) return null;
      const local = socketRef.current?.id;
      const transport = participantSegmentTransportRef.current;
      const readyEpoch = preparedSplitEpochRef.current;
      if (!local || !transport || !readyEpoch || !roomPeerStartupRef.current || !peerDiscoveryRef.current.epoch) {
        return null;
      }
      if (!requestUrl || !isPreparedOriginPackageSegment(requestUrl)) return null;
      const plan = resolvePreparedOrdinalOrigin({
        localId: local,
        signedInSocketIds: [...preparedServePeersRef.current],
        ordinal,
        readyEpoch,
        readyPeerIds: transport.availablePreparedSplitPeers(readyEpoch),
        mediaEligible: true,
        preferredOwnerId: activeMovieSeedRef.current,
      });
      return plan ? { owner: plan.owner, local, transport } : null;
    };
    /** After prior mutual ready, keep cache→local Direct without sticky classic seed. */
    const preparedPostMutualLocalPlan = (requestUrl?: string) => {
      if (!requestUrl || !isPreparedOriginPackageSegment(requestUrl)) return null;
      const health = preparedParityHealthRef.current;
      const local = socketRef.current?.id;
      const transport = participantSegmentTransportRef.current;
      if (!local || !transport || !preparedSplitEnabledRef.current) return null;
      const epoch = preparedSplitEpochRef.current;
      const remoteStillReadyOnEpoch = Boolean(
        epoch && transport.availablePreparedSplitPeers(epoch).length > 0,
      );
      // While the peer still advertises our fixed-seed/parity epoch, do not claim
      // local Direct ownership (dual CDN). Remote ready-clear only (suspension off).
      if (!shouldUsePreparedPostMutualLocalDirect({
        hadMutualReady: health.hadMutualReady,
        suspended: health.suspended,
        remoteStillReadyOnEpoch,
      })) {
        return null;
      }
      return { owner: local, local, transport, localDirectOnly: true as const };
    };
    const cooperativeOwner = (ordinal?: number, requestUrl?: string) => {
      if (ordinal != null) {
        const prepared = preparedCooperativeOwner(ordinal, requestUrl);
        if (prepared) return prepared;
        const postMutual = preparedPostMutualLocalPlan(requestUrl);
        if (postMutual) return postMutual;
        if (
          shouldBlockPreparedClassicSeedFallthrough({
            hadMutualReady: preparedParityHealthRef.current.hadMutualReady,
            suspended: preparedParityHealthRef.current.suspended,
            parityActive: false,
            preparedPackageSegment: Boolean(requestUrl && isPreparedOriginPackageSegment(requestUrl)),
          })
        ) {
          return null;
        }
      }
      return classicCooperativeOwner();
    };
    return {
      requestSegment: requestFromRoom,
      async requestCachedSegment(request, signal) {
        const transport = participantSegmentTransportRef.current;
        if (!transport) throw new Error('No movie peer transport');
        return transport.requestFromPeers(request.key, {
          signal, cursor: hlsPeerCursorRef.current++, discoveryDeadline: performance.now() + 350, cacheOnly: true,
        });
      },
      recoverSegment: (request, signal) => requestFromRoom(request, signal, undefined, true),
      cooperativeOrigin: (ordinal, requestUrl) => {
        const plan = cooperativeOwner(ordinal, requestUrl);
        return plan ? plan.local === plan.owner ? 'local' : 'remote' : null;
      },
      wantsPreparedRecipeVerification: () => (
        preparedSplitEnabledRef.current && !preparedSplitLocalReadyRef.current && preparedSplitEpochRef.current != null
      ),
      notifyPreparedRecipesReady: () => {
        if (!preparedSplitEnabledRef.current || !preparedSplitEpochRef.current) return;
        if (preparedSplitLocalReadyRef.current) return;
        preparedSplitLocalReadyRef.current = true;
        participantSegmentTransportRef.current?.setPreparedSplitHello({
          enabled: true,
          readyEpoch: preparedSplitEpochRef.current,
        });
        p2pLog('prepared-split:local-ready', { epoch: preparedSplitEpochRef.current.slice(0, 12) });
      },
      hasDirectSolePreparedOwner: () => {
        const transport = participantSegmentTransportRef.current;
        const epoch = preparedSplitEpochRef.current;
        if (!transport || !epoch || !preparedSplitLocalReadyRef.current) return false;
        const peers = transport.availablePeers();
        const ready = transport.availablePreparedSplitPeers(epoch);
        return peers.length === 1 && ready.length === 1 && peers[0] === ready[0];
      },
      isMutualPreparedSplitReady: () => {
        if (!preparedSplitEnabledRef.current || !preparedSplitLocalReadyRef.current) return false;
        const local = socketRef.current?.id;
        const epoch = preparedSplitEpochRef.current;
        const transport = participantSegmentTransportRef.current;
        if (!local || !epoch || !transport || !roomPeerStartupRef.current || !peerDiscoveryRef.current.epoch) {
          return false;
        }
        return resolvePreparedOrdinalOrigin({
          localId: local,
          signedInSocketIds: [...preparedServePeersRef.current],
          ordinal: 0,
          readyEpoch: epoch,
          readyPeerIds: transport.availablePreparedSplitPeers(epoch),
          mediaEligible: true,
          preferredOwnerId: activeMovieSeedRef.current,
        }) != null;
      },
      mutualPreparedBlockSize: () => {
        if (!preparedSplitEnabledRef.current || !preparedSplitLocalReadyRef.current) return null;
        const local = socketRef.current?.id;
        const epoch = preparedSplitEpochRef.current;
        const transport = participantSegmentTransportRef.current;
        if (!local || !epoch || !transport || !roomPeerStartupRef.current || !peerDiscoveryRef.current.epoch) {
          return null;
        }
        const mutual = resolvePreparedOrdinalOrigin({
          localId: local,
          signedInSocketIds: [...preparedServePeersRef.current],
          ordinal: 0,
          readyEpoch: epoch,
          readyPeerIds: transport.availablePreparedSplitPeers(epoch),
          mediaEligible: true,
          preferredOwnerId: activeMovieSeedRef.current,
        }) != null;
        if (!mutual) return null;
        return preparedOrdinalBlockSizeFromEpoch(epoch);
      },
      isMovieOutboundCongested: () => {
        const transport = participantSegmentTransportRef.current;
        if (!transport) return false;
        // Prefer the single negotiated prepared/cooperative peer's movie DC;
        // fall back to any-open-channel only when no sole relevant peer exists.
        const epoch = preparedSplitEpochRef.current;
        if (epoch && preparedSplitLocalReadyRef.current) {
          const ready = transport.availablePreparedSplitPeers(epoch);
          if (ready.length === 1) return transport.isMovieOutboundCongested(ready[0]);
        }
        const cooperative = transport.availableCooperativePeers();
        if (cooperative.length === 1) return transport.isMovieOutboundCongested(cooperative[0]);
        return transport.isMovieOutboundCongested();
      },
      async requestCooperativeSegment(request, ordinal, signal, options) {
        const preparedPlan = preparedCooperativeOwner(ordinal, request.url);
        const postMutual = !preparedPlan ? preparedPostMutualLocalPlan(request.url) : null;
        const plan = preparedPlan ?? postMutual ?? (
          shouldBlockPreparedClassicSeedFallthrough({
            hadMutualReady: preparedParityHealthRef.current.hadMutualReady,
            suspended: preparedParityHealthRef.current.suspended,
            parityActive: false,
            preparedPackageSegment: isPreparedOriginPackageSegment(request.url),
          }) ? null : classicCooperativeOwner()
        );
        const preparedEpoch = preparedPlan ? preparedSplitEpochRef.current ?? undefined : undefined;
        const requestSignal = preparedEpoch || postMutual
          ? AbortSignal.any([signal, preparedLeaseRef.current.abort.signal])
          : signal;
        if (!plan) {
          if (options?.cacheOnly) throw new Error('No cached cooperative segment');
          return requestFromRoom(request, signal);
        }
        const epoch = peerDiscoveryRef.current;
        const cursor = hlsPeerCursorRef.current++;
        const isCurrent = () => !requestSignal.aborted && peerDiscoveryRef.current === epoch;
        const requestOwner = async () => {
          const segment = await plan.transport.requestCooperativeOrigin(
            plan.owner,
            request.key,
            requestSignal,
            preparedEpoch,
            preparedEpoch != null ? ordinal : undefined,
          );
          if (!isCurrent()) throw new DOMException('Stale movie fragment', 'AbortError');
          return segment;
        };
        const peers = plan.transport.availablePeers();
        if (options?.skipCache && !options?.cacheOnly) {
          if (postMutual) throw new Error('Prepared parity suspended');
          if (plan.owner === plan.local) throw new Error('Cooperative cache miss');
          return requestOwner();
        }
        if (!options?.cacheOnly && plan.owner !== plan.local && peers.length === 1 && peers[0] === plan.owner) {
          return requestOwner();
        }
        const cacheReplyMs = request.key.includes('|mp4-v1:') && !options?.cacheOnly ? 800 : 350;
        const cached = await plan.transport.requestFromPeers(request.key, {
          signal: requestSignal, cursor, discoveryDeadline: performance.now() + cacheReplyMs, cacheOnly: true,
        }).catch(() => null);
        if (!isCurrent()) throw new DOMException('Stale movie fragment', 'AbortError');
        if (cached?.byteLength) return cached;
        // Post-mutual remote clear: cache miss → local Direct (loader fallback).
        if (options?.cacheOnly || plan.owner === plan.local || postMutual) {
          throw new Error(postMutual ? 'Prepared parity suspended' : 'Cooperative cache miss');
        }
        return requestOwner();
      },
    };
  }, []);

  const getInviteTokenFromUrl = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('token') ?? params.get('inviteToken') ?? pendingJoinTokenRef.current ?? '').trim();
  }, []);

  const getJoinMediaUrlFromUrl = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    const encodedMediaUrl =
      params.get('url') ??
      params.get('videoUrl') ??
      params.get('mediaUrl') ??
      params.get('media');
    if (!encodedMediaUrl) return null;

    try {
      const normalizedBase64 = encodedMediaUrl.trim().replace(/-/g, '+').replace(/_/g, '/');
      const paddedBase64 = normalizedBase64.padEnd(
        normalizedBase64.length + ((4 - (normalizedBase64.length % 4)) % 4),
        '=',
      );
      const decoded = atob(paddedBase64).trim();
      return decoded || null;
    } catch {
      return null;
    }
  }, []);

  const replaceBrowserUrl = useCallback((nextPath: string) => {
    const target = nextPath || '/join';
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current === target) return;
    window.history.replaceState({}, '', withRuntimeBase(target));
    setCurrentPath(withoutRuntimeBase(window.location.pathname));
  }, [setCurrentPath]);

  const replaceBrowserUrlFromInviteLink = useCallback(
    (inviteLink: string) => {
      try {
        const parsed = new URL(inviteLink, window.location.origin);
        replaceBrowserUrl(`${parsed.pathname}${parsed.search}${parsed.hash}`);
      } catch {
        replaceBrowserUrl('/join');
      }
    },
    [replaceBrowserUrl],
  );

  const [userName] = useState(initialUserName);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [roomInviteLink, setRoomInviteLink] = useState<string | null>(null);
  const [roomPersistent, setRoomPersistent] = useState(false);
  const [roomOwner, setRoomOwner] = useState<{ shareId: string; displayName: string | null; avatarUrl?: string | null } | null>(null);
  const [roomQueue, setRoomQueue] = useState<RoomQueueItem[]>([]);
  const [currentQueueItemId, setCurrentQueueItemId] = useState<string | null>(null);
  const [roomOwnerRelationship, setRoomOwnerRelationship] = useState<{ self: boolean; following: boolean; friend: boolean; incoming: boolean; outgoing: boolean } | null>(null);
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [roomParticipantsOpen, setRoomParticipantsOpen] = useState(false);
  const [authUser, setAuthUser] = useState<WatchUser | null>(null);
  const [socialUnread, setSocialUnread] = useState(0);
  const [accountDevices, setAccountDevices] = useState<Device[]>([]);
  const [devicePairing, setDevicePairing] = useState<{ token: string; approvalUrl: string } | null>(null);
  const [deviceQrExpanded, setDeviceQrExpanded] = useState(false);

  useEffect(() => {
    const nextUserId = authUser?.id ?? null;
    if (socketAuthUserIdRef.current === nextUserId) return;
    socketAuthUserIdRef.current = nextUserId;
    const socket = socketRef.current;
    if (!socket) return;
    let cancelled = false;
    const synchronizeAuthorization = async () => {
      let ticket: string | undefined;
      if (nextUserId) {
        const response = await fetch('/api/socket-ticket', {
          method: 'POST',
          credentials: 'include',
        });
        if (!response.ok) return;
        const payload = await response.json() as { ticket?: string };
        ticket = payload.ticket;
        if (!ticket) return;
      }
      if (cancelled) return;
      socket.auth = ticket ? { token: ticket } : {};
      if (!nextUserId) {
        socket.disconnect().connect();
        return;
      }
      if (socket.connected) {
        socket.emit('device:register', {
          deviceId,
          deviceType,
          userName: userName.trim() || initialUserName,
          authToken: ticket,
        });
      }
    };
    void synchronizeAuthorization();
    return () => { cancelled = true; };
  }, [authUser?.id, deviceId, deviceType, initialUserName, userName]);
  const [roomMemberSocketIds, setRoomMemberSocketIds] = useState<string[]>([]);
  const [roomMembers, setRoomMembers] = useState<RoomMember[]>([]);
  const [participantsVisible, setParticipantsVisible] = useState(initialViewerPreferences.participantsVisible);
  const [participantVisibleVideoPeerIds, setParticipantVisibleVideoPeerIds] = useState<string[]>([]);
  const [participantFullVideoPeerId, setParticipantFullVideoPeerId] = useState<string | null>(null);
  const [participantsMutedForMe, setParticipantsMutedForMe] = useState(initialViewerPreferences.participantsMutedForMe);
  const [largeParticipantTiles, setLargeParticipantTiles] = useState(initialViewerPreferences.largeParticipantTiles);
  const [showOtherReactions, setShowOtherReactions] = useState(initialViewerPreferences.showOtherReactions);
  const initialMobileRoomView = useMemo(() => parseMobileRoomViewPreferences(localStorage.getItem(MOBILE_ROOM_VIEW_KEY)), []);
  const [mobileRoomViewMode, setMobileRoomViewMode] = useState<MobileRoomViewMode>(initialMobileRoomView.mode);
  const [mobileMovieMuted, setMobileMovieMuted] = useState(initialMobileRoomView.movieMuted);
  const [mobileMovieOverlayHidden, setMobileMovieOverlayHidden] = useState(initialMobileRoomView.movieOverlayHidden);
  const [mobilePipStatus, setMobilePipStatus] = useState<string | null>(null);
  const [activeSpeakerPeerId, setActiveSpeakerPeerId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
  const confirmSensitiveAction = useCallback((title: string, message: string, confirmLabel: string, onConfirm: () => void | Promise<void>) => setConfirmation({ title, message, confirmLabel, onConfirm }), []);
  const [availableRooms, setAvailableRooms] = useState<DiscoveryRoom[]>([]);
  const [discoveryClock, setDiscoveryClock] = useState(() => Date.now());
  const [urlVideoFrameVisible, setUrlVideoFrameVisible] = useState(false);
  const [streamVideoFrameVisible, setStreamVideoFrameVisible] = useState(false);
  const [playerMounted, setPlayerMounted] = useState(false);
  const [exitTransitionPending, setExitTransitionPending] = useState(false);
  const [flyingReactions, setFlyingReactions] = useState<FlyingReaction[]>([]);
  const [waiterLink, setWaiterLink] = useState<string | null>(null);
  const [sourceType, setSourceType] = useState<SourceType | null>(null);
  const [sourceMediaUrl, setSourceMediaUrl] = useState<string | null>(null);
  const [roomPreparedPlayback, setPreparedPlayback] = useState<PreparedPlaybackDescriptor | null>(null);
  const preparedPlayback = authUser?.id ? roomPreparedPlayback : null;
  const preparedServePeersRef = useRef<Set<string>>(new Set());
  preparedServePeersRef.current = new Set(roomMembers.filter(member => member.userId).map(member => member.socketId));
  const peerDiscoveryEpoch = roomId && roomMemberSocketIds.length
    ? JSON.stringify([roomId, ...[...roomMemberSocketIds].sort()])
    : '';
  if (peerDiscoveryRef.current.epoch !== peerDiscoveryEpoch) {
    peerDiscoveryRef.current = { epoch: peerDiscoveryEpoch, deadline: 0 };
  }
  activeMovieSeedRef.current = roomMembers[0]?.socketId;
  const sourceSeedEpoch = JSON.stringify([
    roomId,
    sourceMediaUrl,
    currentQueueItemId,
    preparedPlayback?.renditionRevision ?? 0,
  ]);
  if (sourceSeedRef.current?.epoch !== sourceSeedEpoch) {
    const first = roomMembers[0];
    sourceSeedRef.current = {
      epoch: sourceSeedEpoch,
      direct: first ? first.socketId === socketRef.current?.id : roomPeerStartupRef.current?.seed === true,
    };
  }
  const [sourcePublisherSocketId, setSourcePublisherSocketId] = useState<string | null>(null);
  const [playbackDurationMs, setPlaybackDurationMs] = useState(0);
  const [playbackAnchorStartedAtMs, setPlaybackAnchorStartedAtMs] = useState<number | null>(null);
  const [playbackAnchorPositionMs, setPlaybackAnchorPositionMs] = useState<number | null>(null);
  const [, setStatus] = useState('Idle');
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [playbackBufferedMs, setPlaybackBufferedMs] = useState(0);
  const [isPlaybackPaused, setIsPlaybackPaused] = useState(true);
  const [desktopChromeIdle, setDesktopChromeIdle] = useState(false);
  const [isPlayerFullscreen, setIsPlayerFullscreen] = useState(false);
  const [playbackVolume, setPlaybackVolume] = useState(1);
  const [safariUrlAutoplayMuted, setSafariUrlAutoplayMuted] = useState(false);
  const [safariUrlSoundUnlocked, setSafariUrlSoundUnlocked] = useState(false);
  const [urlAutoplayOnMount, setUrlAutoplayOnMount] = useState(false);
  const [playerBrightness, setPlayerBrightness] = useState(1.02);
  const [playerContrast, setPlayerContrast] = useState(1.08);
  const [videoAdjustOsd, setVideoAdjustOsd] = useState<{
    kind: 'brightness' | 'contrast' | 'volume' | 'playback';
    text: string;
    level?: number;
  } | null>(null);
  const {
    controlsFabOpen,
    bottomChromeVisible,
    setErrorText,
    setCopiedMessage,
    setControlsFabOpen,
    setBottomChromeVisible,
    setQualityMenuAnchor,
    setAudioMenuAnchor,
    closeQualityMenu,
    closeAudioMenu,
  } = useAppUiStore();
  const { push: pushDialog } = React.useContext(DialogContext);
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const mobileChromeHideTimerRef = useRef<number | null>(null);
  const desktopChromeHideTimerRef = useRef<number | null>(null);
  const desktopChromeHeldRef = useRef(false);
  const playbackUiRafRef = useRef<number | null>(null);
  const playbackLabelRef = useRef<HTMLParagraphElement | null>(null);
  const playbackSliderRef = useRef<HTMLInputElement | null>(null);
  const isSliderDraggingRef = useRef(false);
  const pendingUrlSeekRef = useRef<PendingUrlSeek | null>(null);
  const playbackPositionMsRef = useRef(0);
  const playbackDurationMsRef = useRef(0);
  const playbackAnchorStartedAtMsRef = useRef<number | null>(null);
  const playbackAnchorPositionMsRef = useRef<number | null>(null);
  const isPlaybackPausedRef = useRef(true);
  const videoAdjustOsdTimerRef = useRef<number | null>(null);
  const lastNonZeroVolumeRef = useRef(1);
  const safariUrlAutoplayMutedRef = useRef(false);
  const safariUrlSoundUnlockedRef = useRef(false);
  const pendingLocalFileStartupSyncRef = useRef(false);
  const pendingUrlStartupSyncRef = useRef(false);
  const pendingUrlAutoplayRef = useRef(false);
  const {
    peersRef,
    remoteStreams,
    cleanupPeer,
    clearPeers,
    emitSignal,
    createPeerConnection,
    createOfferToPeer,
  } = useWebRtcPeers({
    socketRef,
    localStreamRef,
  });
  const closeControlsFab = useCallback(() => {
    setControlsFabOpen(false);
  }, [setControlsFabOpen]);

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
  useEffect(() => {
    roomIdRef.current = roomId;
    if (roomId) pendingJoinTokenRef.current = null;
  }, [roomId]);

  useEffect(() => {
    document.documentElement.dataset.watchRoomMode = roomId ? 'active' : 'inactive';
    return () => {
      delete document.documentElement.dataset.watchRoomMode;
    };
  }, [roomId]);

  useEffect(() => {
    if (!authUser) { setSocialUnread(0); return; }
    let cancelled = false;
    const refresh = () => void fetch('/api/social/unread', { credentials: 'include' })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => { if (!cancelled && payload) setSocialUnread(Math.max(0, Number(payload.total) || 0)); });
    refresh();
    window.addEventListener('focus', refresh);
    return () => { cancelled = true; window.removeEventListener('focus', refresh); };
  }, [authUser]);

  const refreshAccountDevices = useCallback(async () => {
    if (!authUser) { setAccountDevices([]); return; }
    const response = await fetch('/api/me', { credentials: 'include' });
    if (!response.ok) return;
    const payload = await response.json() as { devices?: Device[] };
    setAccountDevices(payload.devices ?? []);
  }, [authUser]);

  useEffect(() => {
    void refreshAccountDevices();
    if (!authUser) return;
    const refreshOnFocus = () => void refreshAccountDevices();
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [authUser, refreshAccountDevices]);

  useEffect(() => {
    if (roomId) { setDevicePairing(null); return; }
    let cancelled = false;
    void fetch('/api/device-pairings', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, ...currentDeviceMetadata() }),
    }).then((response) => response.ok ? response.json() : null)
      .then((pairing) => { if (!cancelled && pairing?.token && pairing?.approvalUrl) setDevicePairing(pairing); });
    return () => { cancelled = true; };
  }, [authUser?.id, deviceId, roomId]);

  useEffect(() => {
    if (!devicePairing) return;
    let cancelled = false;
    const poll = async () => {
      const response = await fetch(`/api/device-pairings/${encodeURIComponent(devicePairing.token)}`, { credentials: 'include' });
      if (!response.ok || cancelled) return;
      const payload = await response.json() as { status?: string };
      if (payload.status === 'approved') window.location.reload();
    };
    const timer = window.setInterval(() => void poll(), 1200);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [devicePairing]);

  useEffect(() => {
    sourceTypeRef.current = sourceType;
  }, [sourceType]);

  useEffect(() => {
    sourceMediaUrlRef.current = sourceMediaUrl;
  }, [sourceMediaUrl]);

  useEffect(() => {
    preparedPlaybackRef.current = preparedPlayback;
  }, [preparedPlayback]);

  // Playback-only URL (prepared absolute when valid); canonical sourceMediaUrl stays queue/share identity.
  const urlPlaybackMediaUrl = useMemo(
    () => effectiveUrlMediaUrl(sourceMediaUrl, preparedPlayback),
    [sourceMediaUrl, preparedPlayback],
  );
  const urlPlaybackCacheEpoch = useMemo(
    () => playbackMediaCacheEpoch(roomId, urlPlaybackMediaUrl, preparedPlayback?.renditionRevision ?? null)
      ?? (urlPlaybackMediaUrl == null
        ? null
        : `\u0000${urlPlaybackMediaUrl}\u0000${preparedPlayback?.renditionRevision ?? 0}`),
    [roomId, urlPlaybackMediaUrl, preparedPlayback?.renditionRevision],
  );

  useEffect(() => {
    urlPlaybackMediaUrlRef.current = urlPlaybackMediaUrl;
  }, [urlPlaybackMediaUrl]);

  useEffect(() => {
    sourcePublisherSocketIdRef.current = sourcePublisherSocketId;
  }, [sourcePublisherSocketId]);

  const inviteLinkFromUrl = useMemo(() => {
    const token = getInviteTokenFromUrl();
    if (!token) return null;
    return `${window.location.origin}${withRuntimeBase(`/join?token=${encodeURIComponent(token)}`)}`;
  }, [getInviteTokenFromUrl]);
  const qrLink = roomId ? (roomInviteLink ?? inviteLinkFromUrl) : (devicePairing?.approvalUrl ?? waiterLink);
  const qrImageSrc = qrLink ? `/api/qr?url=${encodeURIComponent(qrLink)}&size=480` : null;
  const connectWithRoomOwner = useCallback(async (kind: 'follow' | 'friend-request') => {
    if (!roomOwner) return;
    const response = await fetch(`/api/profiles/${encodeURIComponent(roomOwner.shareId)}/${kind}`, {
      method: 'POST',
      credentials: 'include',
    });
    if (response.status === 401) {
      setAuthDialogOpen(true);
      return;
    }
    if (response.ok) {
      setRoomOwnerRelationship((current) => current ? {
        ...current,
        ...(kind === 'follow' ? { following: true } : current.incoming ? { friend: true, incoming: false } : { outgoing: true }),
      } : current);
    }
    setCopiedMessage(response.ok ? (kind === 'follow' ? 'Вы подписались' : 'Заявка отправлена') : 'Не удалось выполнить действие');
  }, [roomOwner, setCopiedMessage]);
  const rejectRoomOwnerFriendRequest = useCallback(async () => {
    if (!roomOwner) return;
    const response = await fetch(`/api/profiles/${encodeURIComponent(roomOwner.shareId)}/friend-request`, { method: 'DELETE', credentials: 'include' });
    if (response.ok) setRoomOwnerRelationship((current) => current ? { ...current, incoming: false } : current);
    setCopiedMessage(response.ok ? 'Заявка отклонена' : 'Не удалось отклонить заявку');
  }, [roomOwner, setCopiedMessage]);
  const cancelRoomOwnerFriendRequest = useCallback(async () => {
    if (!roomOwner) return;
    const response = await fetch(`/api/profiles/${encodeURIComponent(roomOwner.shareId)}/friend-request`, { method: 'DELETE', credentials: 'include' });
    if (response.ok) setRoomOwnerRelationship((current) => current ? { ...current, outgoing: false } : current);
    setCopiedMessage(response.ok ? 'Заявка отменена' : 'Не удалось отменить заявку');
  }, [roomOwner, setCopiedMessage]);
  const removeRoomOwnerFriend = useCallback(async () => {
    if (!roomOwner) return;
    const response = await fetch(`/api/profiles/${encodeURIComponent(roomOwner.shareId)}/friend`, { method: 'DELETE', credentials: 'include' });
    if (response.ok) setRoomOwnerRelationship((current) => current ? { ...current, friend: false } : current);
    setCopiedMessage(response.ok ? 'Удалено из друзей' : 'Не удалось удалить из друзей');
  }, [roomOwner, setCopiedMessage]);
  useEffect(() => {
    setRoomOwnerRelationship(null);
    if (!roomOwner || !authUser) return;
    let cancelled = false;
    void fetch(`/api/profiles/${encodeURIComponent(roomOwner.shareId)}/relationship`, { credentials: 'include' })
      .then((response) => response.ok ? response.json() : null)
      .then((relationship) => { if (!cancelled && relationship) setRoomOwnerRelationship(relationship); });
    return () => { cancelled = true; };
  }, [authUser, roomOwner]);
  const showRoomOwnerActions = Boolean(roomId && roomOwner && roomOwner.shareId !== authUser?.shareId && !roomOwnerRelationship?.self);
  const isOwnRoom = Boolean(roomOwner && (roomOwner.shareId === authUser?.shareId || roomOwnerRelationship?.self));
  const roomOwnerActions = showRoomOwnerActions ? <>
    <Typography variant="caption" sx={{ alignSelf: 'center', color: 'rgba(255,255,255,.68)', whiteSpace: 'nowrap' }}>Хозяин: {roomOwner?.displayName || 'пользователь Watch'}</Typography>
    {!roomOwnerRelationship?.following && <Button size="small" color="inherit" onClick={() => void connectWithRoomOwner('follow')}>Подписаться</Button>}
    {!roomOwnerRelationship?.friend && !roomOwnerRelationship?.outgoing && <Button size="small" color="inherit" onClick={() => void connectWithRoomOwner('friend-request')}>{roomOwnerRelationship?.incoming ? 'Принять' : 'В друзья'}</Button>}
    {Boolean(roomOwnerRelationship?.outgoing) && <Button size="small" color="inherit" onClick={() => confirmSensitiveAction('Отменить заявку?', 'Отправленная заявка в друзья будет отозвана.', 'Отменить заявку', cancelRoomOwnerFriendRequest)}>Отменить заявку</Button>}
    {Boolean(roomOwnerRelationship?.incoming) && <Button size="small" color="inherit" onClick={() => confirmSensitiveAction('Отклонить заявку?', `Заявка от ${roomOwner?.displayName || 'пользователя Watch'} будет отклонена.`, 'Отклонить', rejectRoomOwnerFriendRequest)}>Отклонить</Button>}
    {roomOwnerRelationship?.friend && <Button size="small" color="inherit" onClick={() => confirmSensitiveAction('Удалить из друзей?', `${roomOwner?.displayName || 'Пользователь Watch'} будет удалён из списка друзей.`, 'Удалить', removeRoomOwnerFriend)}>Удалить из друзей</Button>}
  </> : null;
  const hasPlayableSource = sourceType !== null && sourceType !== 'none';
  const canTransport = hasPlayableSource && sourceType !== 'webrtc_camera';
  const firstRemoteEntry = Object.entries(remoteStreams)[0] ?? null;
  const activeRemoteStream = firstRemoteEntry?.[1] ?? null;
  const showPlayer = Boolean(
    (roomId && hasPlayableSource) ||
    (sourceType === 'url' && sourceMediaUrl),
  );
  const playerTransitionVisible = showPlayer && !exitTransitionPending;
  const [lobbyMounted, setLobbyMounted] = useState(() => !showPlayer);
  const renderLegacyLobby = useMemo<boolean>(() => false, []);

  useEffect(() => {
    if (!playerTransitionVisible) setLobbyMounted(true);
    if (playerTransitionVisible) setPlayerMounted(true);
  }, [playerTransitionVisible]);

  useEffect(() => {
    if (!roomId) setExitTransitionPending(false);
  }, [roomId]);

  const refreshAvailableRooms = useCallback(() => {
    if (showPlayer || !authUser) { setAvailableRooms([]); return; }
    const requestId = ++availableRoomsRequestRef.current;
    void fetch(`/api/social?deviceId=${encodeURIComponent(deviceId)}`, { credentials: 'include' })
      .then((response) => response.ok ? response.json() : null)
      .then((social) => {
        if (requestId !== availableRoomsRequestRef.current) return;
        const rooms = (social?.rooms ?? []) as DiscoveryRoom[];
        setAvailableRooms([...new Map(rooms.map((room) => [room.roomId, room])).values()]);
      })
      .catch(() => undefined);
  }, [authUser, deviceId, showPlayer]);

  useEffect(() => {
    if (showPlayer) return;
    refreshAvailableRooms();
  }, [refreshAvailableRooms, showPlayer]);

  useEffect(() => {
    if (!availableRooms.some((room) => room.playback && !room.playback.paused)) return;
    const timer = window.setInterval(() => setDiscoveryClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [availableRooms]);
  const {
    urlLoaderOverlayRef,
    urlLoaderLabelRef,
    urlLastProgressAtMsRef,
    urlHasOpenedRef,
    urlLoaderShowTimerRef,
    setUrlLoaderVisibility,
    hideUrlLoaderIfPlaybackAlive,
    maybeShowUrlBufferingLoader,
  } = useUrlLoader({
    showPlayer,
    sourceType,
    sourceMediaUrl: urlPlaybackCacheEpoch ?? urlPlaybackMediaUrl,
    isPlaybackPaused,
    isPlaybackPausedRef,
    urlVideoRef,
    pendingUrlAutoplayRef,
    setUrlAutoplayOnMount,
  });
  const p2pHlsMode = useMemo(() => {
    if (!roomId || sourceType !== 'url' || !urlPlaybackMediaUrl) return undefined;
    let pathname = urlPlaybackMediaUrl.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
    try {
      pathname = new URL(urlPlaybackMediaUrl, window.location.href).pathname.toLowerCase();
    } catch {
      // Use the query-free fallback pathname above.
    }
    if (!pathname.endsWith('.m3u8') && !pathname.endsWith('.m3u')) return undefined;
    // Classic first-member seed matches fixed-seed-v2 preferredOwnerId; fall back to publisher.
    if (sourceSeedRef.current) {
      return sourceSeedRef.current.direct ? 'seed' as const : 'peer' as const;
    }
    if (!sourcePublisherSocketId) return undefined;
    return socketRef.current?.id === sourcePublisherSocketId ? 'seed' as const : 'peer' as const;
  }, [roomId, urlPlaybackMediaUrl, sourcePublisherSocketId, sourceType, roomMembers]);
  useEffect(() => {
    p2pLog('mode', { roomId: roomId ?? null, mode: p2pHlsMode ?? 'disabled', hasPublisher: Boolean(sourcePublisherSocketId) });
  }, [p2pHlsMode, roomId, sourcePublisherSocketId]);
  const {
    qualityOptions,
    selectedQualityLevel,
    audioTrackOptions,
    activeHlsTransport,
    selectedAudioTrackIndex,
    clearPlaybackVariantOptions,
    cleanupHlsPlayer,
    onSelectQualityLevel,
    onSelectAudioTrack,
    logUrlPlaybackDebug,
    waitForVideoMetadata,
    waitForVideoCurrentData,
    tryAutoplayUrlVideo,
    tryAutoplayHiddenVideo,
    applyPlaybackToUrlVideo,
  } = useUrlPlayback({
    roomId,
    sourceType,
    sourceMediaUrl: urlPlaybackMediaUrl,
    preparedPlaybackUrl: preparedPlayback?.effectivePlaybackUrl ?? null,
    mediaCacheEpoch: urlPlaybackCacheEpoch,
    playbackPositionMs,
    isPlaybackPaused,
    isSafariClient,
    playerMounted,
    roomIdRef,
    sourceTypeRef,
    sourceMediaUrlRef: urlPlaybackMediaUrlRef,
    urlVideoRef,
    isPlaybackPausedRef,
    playbackPositionMsRef,
    safariUrlAutoplayMutedRef,
    safariUrlSoundUnlockedRef,
    pendingUrlAutoplayRef,
    urlHasOpenedRef,
    maybeShowUrlBufferingLoader,
    setUrlLoaderVisibility,
    setSafariUrlAutoplayMuted,
    setErrorText,
    closeQualityMenu,
    closeAudioMenu,
    hlsPeerMode: p2pHlsMode,
    hlsPeerTransport,
    hlsSegmentStore: hlsSegmentStoreRef.current,
  });
  const playerTransportLabel = useMemo<'direct' | 'hls' | 'dash' | 'p2p' | 'webrtc' | undefined>(() => {
    if (!showPlayer || !sourceType || sourceType === 'none') return undefined;
    if (sourceType === 'webrtc_file' || sourceType === 'webrtc_camera') return 'webrtc';
    const rawPath = urlPlaybackMediaUrl?.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
    let pathname = rawPath;
    try { pathname = new URL(urlPlaybackMediaUrl ?? '', window.location.href).pathname.toLowerCase(); } catch { /* use raw path */ }
    if (pathname.endsWith('.mpd')) return 'dash';
    if (pathname.endsWith('.m3u8') || pathname.endsWith('.m3u')) {
      if (activeHlsTransport === 'peer') return 'p2p';
      return 'hls';
    }
    return 'direct';
  }, [activeHlsTransport, showPlayer, urlPlaybackMediaUrl, sourceType]);
  const clearMobileChromeHideTimer = useCallback(() => {
    if (mobileChromeHideTimerRef.current !== null) {
      window.clearTimeout(mobileChromeHideTimerRef.current);
      mobileChromeHideTimerRef.current = null;
    }
  }, []);
  const showMobileBottomChrome = useCallback(() => {
    clearMobileChromeHideTimer();
    setBottomChromeVisible(true);
  }, [clearMobileChromeHideTimer, setBottomChromeVisible]);
  const scheduleMobileBottomChromeHide = useCallback(() => {
    if (!showPlayer || !isMobileClient || isPlaybackPausedRef.current) return;
    clearMobileChromeHideTimer();
    mobileChromeHideTimerRef.current = window.setTimeout(() => {
      setBottomChromeVisible(false);
      mobileChromeHideTimerRef.current = null;
    }, 5000);
  }, [clearMobileChromeHideTimer, isMobileClient, setBottomChromeVisible, showPlayer]);
  const effectiveDurationMs = playbackDurationMs > 0 ? playbackDurationMs : playbackPositionMs;
  const useHoursClock = effectiveDurationMs >= 3600000;
  const playbackPositionLabel = formatPlaybackClock(playbackPositionMs, useHoursClock);
  const playbackDurationLabel = formatPlaybackClock(effectiveDurationMs, useHoursClock);
  const hasQualitySelector = qualityOptions.length > 0;
  const hasAudioSelector = audioTrackOptions.length > 1;
  const sliderMaxSeconds = Math.max(
    1,
    Math.round((playbackDurationMs > 0 ? playbackDurationMs : playbackPositionMs) / 1000),
  );
  const canSeekPlayback = canTransport;
  const canTogglePlayback = canTransport;
  const qrTitle = !roomId ? 'QR код этого устройства' : 'Мы здесь';
  const qrHint = roomId
    ? 'Отсканируйте код, чтобы войти в комнату.'
    : 'Отсканируйте устройство для авторизации или входа в комнату';
  const isMuted = playbackVolume <= 0.001;
  const mobileParticipantsMode = isMobileViewModeClient && mobileRoomViewMode === 'participants';

  const getActivePlaybackElement = useCallback(() => {
    if (sourceType === 'url') return urlVideoRef.current;
    return streamVideoRef.current;
  }, [sourceType]);

  const requestMobilePictureInPicture = useCallback(async () => {
    const target = mobileParticipantsMode ? participantPipVideoRef.current : getActivePlaybackElement();
    if (!target || !document.pictureInPictureEnabled || typeof target.requestPictureInPicture !== 'function') {
      const message = 'PiP недоступен в этом браузере; воспроизведение внутри комнаты продолжится';
      setMobilePipStatus(message);
      setCopiedMessage(message);
      return;
    }
    try {
      await target.requestPictureInPicture();
      const message = mobileParticipantsMode ? 'В PiP показывается активный участник; ваше маленькое окно зависит от поддержки браузера' : null;
      setMobilePipStatus(message);
      if (message) setCopiedMessage(message);
    } catch {
      const message = 'Браузер не разрешил PiP; воспроизведение внутри комнаты продолжится';
      setMobilePipStatus(message);
      setCopiedMessage(message);
    }
  }, [getActivePlaybackElement, mobileParticipantsMode, setCopiedMessage]);

  const updateBufferedPlayback = useCallback((video: HTMLVideoElement) => {
    let bufferedEndSeconds = 0;
    for (let index = 0; index < video.buffered.length; index += 1) {
      bufferedEndSeconds = Math.max(bufferedEndSeconds, video.buffered.end(index));
    }
    setPlaybackBufferedMs(Math.max(0, Math.round(bufferedEndSeconds * 1000)));
  }, []);

  useEffect(() => {
    setPlaybackBufferedMs(0);
  }, [sourceMediaUrl, sourceType]);

  useEffect(() => {
    if (!roomId) return;
    const publishPreview = (force = false) => {
      const video = sourceType === 'url'
        ? urlVideoRef.current
        : socketRef.current?.id === sourcePublisherSocketId
          ? localVideoRef.current
          : streamVideoRef.current;
      if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth < 1 || video.videoHeight < 1) {
        console.info('[RoomPreview] capture:skip', { roomId, reason: 'video-not-ready', sourceType, hasVideo: Boolean(video), readyState: video?.readyState ?? null, size: video ? `${video.videoWidth}x${video.videoHeight}` : null });
        return;
      }
      if (!force && video.paused) {
        console.info('[RoomPreview] capture:skip', { roomId, reason: 'paused', sourceType, currentTime: video.currentTime });
        return;
      }
      const width = Math.min(320, video.videoWidth);
      const height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      try {
        canvas.getContext('2d')?.drawImage(video, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', .55);
        if (dataUrl.length <= 100_000) {
          const frameTimeMs = Math.round(video.currentTime * 1000);
          console.info('[RoomPreview] capture:send', { roomId, socketId: socketRef.current?.id ?? null, sourceType, frameTimeMs, paused: video.paused, size: `${width}x${height}`, bytes: dataUrl.length });
          socketRef.current?.emit('room:preview', { dataUrl, frameTimeMs });
        } else {
          console.info('[RoomPreview] capture:skip', { roomId, reason: 'jpeg-too-large', bytes: dataUrl.length });
        }
      } catch (error) {
        console.warn('[RoomPreview] capture:failed', { roomId, sourceType, currentTime: video.currentTime, error: error instanceof Error ? error.message : String(error) });
        if (sourceType === 'url') {
          const frameTimeMs = Math.round(video.currentTime * 1000);
          console.info('[RoomPreview] capture:server-request', { roomId, socketId: socketRef.current?.id ?? null, frameTimeMs });
          socketRef.current?.emit('room:preview_capture_request', { frameTimeMs });
        }
      }
    };
    const video = sourceType === 'url'
      ? urlVideoRef.current
      : socketRef.current?.id === sourcePublisherSocketId
        ? localVideoRef.current
        : streamVideoRef.current;
    const handleFrameReady = () => publishPreview(true);
    const handlePreviewResult = (result: { accepted?: boolean; reason?: string; publisherSocketId?: string | null; frameTimeMs?: number | null; updatedAt?: number }) => {
      console.info('[RoomPreview] server:result', { roomId, ...result });
    };
    socketRef.current?.on('room:preview_result', handlePreviewResult);
    video?.addEventListener('loadeddata', handleFrameReady);
    video?.addEventListener('seeked', handleFrameReady);
    video?.addEventListener('play', handleFrameReady);
    video?.addEventListener('pause', handleFrameReady);
    const initialTimer = window.setTimeout(() => publishPreview(true), 1200);
    const interval = window.setInterval(() => publishPreview(false), 5_000);
    return () => {
      video?.removeEventListener('loadeddata', handleFrameReady);
      video?.removeEventListener('seeked', handleFrameReady);
      video?.removeEventListener('play', handleFrameReady);
      video?.removeEventListener('pause', handleFrameReady);
      socketRef.current?.off('room:preview_result', handlePreviewResult);
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [roomId, roomMembers, sourcePublisherSocketId, sourceType]);

  const showVideoAdjustOsd = useCallback((kind: 'brightness' | 'contrast' | 'volume', value: number) => {
    const rawLevel = Math.round(value * 100);
    const levelMax = kind === 'brightness' ? 160 : kind === 'contrast' ? 180 : 100;
    const level = Math.max(0, Math.min(100, (rawLevel / levelMax) * 100));
    setVideoAdjustOsd({
      kind,
      text: `${kind === 'brightness' ? 'Brightness' : kind === 'contrast' ? 'Contrast' : 'Volume'} ${rawLevel}%`,
      level,
    });
    if (videoAdjustOsdTimerRef.current !== null) {
      window.clearTimeout(videoAdjustOsdTimerRef.current);
    }
    videoAdjustOsdTimerRef.current = window.setTimeout(() => {
      setVideoAdjustOsd(null);
      videoAdjustOsdTimerRef.current = null;
    }, 1000);
  }, []);

  const showPlaybackTimingOsd = useCallback((positionMs: number) => {
    if (!isMobileClient) return;
    const durationMs = playbackDurationMsRef.current > 0
      ? playbackDurationMsRef.current
      : Math.max(0, positionMs);
    const withHours = durationMs >= 3600000;
    setVideoAdjustOsd({
      kind: 'playback',
      text: `${formatPlaybackClock(positionMs, withHours)} / ${formatPlaybackClock(durationMs, withHours)}`,
    });
    if (videoAdjustOsdTimerRef.current !== null) {
      window.clearTimeout(videoAdjustOsdTimerRef.current);
    }
    videoAdjustOsdTimerRef.current = window.setTimeout(() => {
      setVideoAdjustOsd(null);
      videoAdjustOsdTimerRef.current = null;
    }, 1200);
  }, [isMobileClient]);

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
      video.muted = normalizedVolume <= 0.001;
    }
    showVideoAdjustOsd('volume', normalizedVolume);
  }, [getActivePlaybackElement, showVideoAdjustOsd]);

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
      showVideoAdjustOsd('brightness', nextValue);
      return nextValue;
    });
  }, [showVideoAdjustOsd]);

  const adjustPlayerContrast = useCallback((delta: number) => {
    setPlayerContrast((prev) => {
      const nextValue = Math.max(0.4, Math.min(1.8, prev + delta));
      showVideoAdjustOsd('contrast', nextValue);
      return nextValue;
    });
  }, [showVideoAdjustOsd]);

  const renderPlaybackUi = useCallback((positionMs: number) => {
    const pending = pendingUrlSeekRef.current;
    if (pending && !shouldHoldUrlSeek(pending, performance.now())) pendingUrlSeekRef.current = null;
    if (pendingUrlSeekRef.current && !isSliderDraggingRef.current) {
      positionMs = pendingUrlSeekRef.current.targetMs;
    }
    const durationMs = playbackDurationMsRef.current > 0
      ? playbackDurationMsRef.current
      : Math.max(0, positionMs);
    const withHours = durationMs >= 3600000;
    if (playbackLabelRef.current) {
      playbackLabelRef.current.textContent = formatPlaybackClock(positionMs, withHours);
    }
    const slider = playbackSliderRef.current;
    if (!slider) return;
    const maxSeconds = Math.max(1, Math.round(durationMs / 1000));
    const valueSeconds = Math.max(0, Math.min(maxSeconds, Math.round(positionMs / 1000)));
    slider.style.setProperty('--seek-fill', `${Math.max(0, Math.min(100, (valueSeconds / maxSeconds) * 100))}%`);
    if (isSliderDraggingRef.current) return;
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
    video.muted = safariUrlAutoplayMutedRef.current || playbackVolume <= 0.001;
  }, [getActivePlaybackElement, playbackVolume]);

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

  const scheduleDesktopChromeHide = useCallback(() => {
    if (desktopChromeHideTimerRef.current !== null) window.clearTimeout(desktopChromeHideTimerRef.current);
    setDesktopChromeIdle(false);
    if (!showPlayer || isMobileClient || isPlaybackPausedRef.current || desktopChromeHeldRef.current) return;
    desktopChromeHideTimerRef.current = window.setTimeout(() => {
      setDesktopChromeIdle(true);
      desktopChromeHideTimerRef.current = null;
    }, 3000);
  }, [isMobileClient, showPlayer]);

  const holdDesktopChrome = useCallback(() => {
    desktopChromeHeldRef.current = true;
    if (desktopChromeHideTimerRef.current !== null) {
      window.clearTimeout(desktopChromeHideTimerRef.current);
      desktopChromeHideTimerRef.current = null;
    }
    setDesktopChromeIdle(false);
  }, []);

  const releaseDesktopChrome = useCallback(() => {
    desktopChromeHeldRef.current = false;
    scheduleDesktopChromeHide();
  }, [scheduleDesktopChromeHide]);

  useEffect(() => {
    if (!showPlayer || isMobileClient || isPlaybackPaused) {
      if (desktopChromeHideTimerRef.current !== null) window.clearTimeout(desktopChromeHideTimerRef.current);
      desktopChromeHideTimerRef.current = null;
      setDesktopChromeIdle(false);
      return;
    }
    scheduleDesktopChromeHide();
  }, [isMobileClient, isPlaybackPaused, scheduleDesktopChromeHide, showPlayer]);

  useEffect(() => () => {
    if (videoAdjustOsdTimerRef.current !== null) {
      window.clearTimeout(videoAdjustOsdTimerRef.current);
      videoAdjustOsdTimerRef.current = null;
    }
    if (urlLoaderShowTimerRef.current !== null) {
      window.clearTimeout(urlLoaderShowTimerRef.current);
      urlLoaderShowTimerRef.current = null;
    }
    clearMobileChromeHideTimer();
    if (desktopChromeHideTimerRef.current !== null) window.clearTimeout(desktopChromeHideTimerRef.current);
  }, [clearMobileChromeHideTimer, urlLoaderShowTimerRef]);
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
    pendingUrlSeekRef.current = null;
    roomPeerStartupRef.current = null;
    sourceSeedRef.current = null;
    activeMovieSeedRef.current = undefined;
    preparedSplitEpochRef.current = null;
    preparedSplitLocalReadyRef.current = false;
    preparedSplitEnabledRef.current = false;
    preparedParityHealthRef.current = resetPreparedParityHealth();
    preparedLeaseRef.current.abort.abort();
    preparedLeaseRef.current = { key: '', abort: new AbortController() };
    cleanupHlsPlayer();
    clearPlaybackVariantOptions();
    setRoomId(null);
    setRoomInviteLink(null);
    setRoomPersistent(false);
    setRoomOwner(null);
    setRoomOwnerRelationship(null);
    setRoomQueue([]);
    setCurrentQueueItemId(null);
    setSourceType(null);
    setSourceMediaUrl(null);
    setPreparedPlayback(null);
    setUrlAutoplayOnMount(false);
    setSourcePublisherSocketId(null);
    setPlaybackDurationMs(0);
    setPlaybackAnchorStartedAtMs(null);
    setPlaybackAnchorPositionMs(null);
    setPlaybackPositionMs(0);
    setIsPlaybackPaused(true);
    safariUrlAutoplayMutedRef.current = false;
    safariUrlSoundUnlockedRef.current = false;
    pendingLocalFileStartupSyncRef.current = false;
    pendingUrlStartupSyncRef.current = false;
    urlHasOpenedRef.current = false;
    urlLastProgressAtMsRef.current = 0;
    setSafariUrlAutoplayMuted(false);
    setSafariUrlSoundUnlocked(false);
    setUrlLoaderVisibility(false);
    clearPeers();

    if (urlVideoRef.current) {
      urlVideoRef.current.pause();
      urlVideoRef.current.removeAttribute('src');
      urlVideoRef.current.load();
    }
  }, [
    clearPeers,
    clearPlaybackVariantOptions,
    cleanupHlsPlayer,
    setUrlLoaderVisibility,
    urlHasOpenedRef,
    urlLastProgressAtMsRef,
    urlLoaderShowTimerRef,
  ]);

  const enterWaiterMode = useCallback(() => {
    socketRef.current?.emit('waiter:register', {
      deviceId,
      deviceType,
    });
    setStatus('Waiter mode');
  }, [deviceId, deviceType]);

  const applyPlaybackSnapshot = useCallback(
    (playback?: {
      positionMs?: number;
      paused?: boolean;
      anchorStartedAtMs?: number | null;
      anchorPositionMs?: number | null;
    }, exactUrlSeek = false) => {
      const paused = playback?.paused ?? true;
      const basePosition = Math.max(0, playback?.positionMs ?? 0);
      pendingUrlSeekRef.current = exactUrlSeek
        ? { targetMs: basePosition, expiresAt: performance.now() + 8_000, acknowledged: true }
        : null;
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

      const { startedAtMs: anchorStartedAtMs, positionMs: anchorPositionMs, livePositionMs } =
        resolvePlaybackAnchor({ ...playback, positionMs: basePosition }, Date.now(), exactUrlSeek);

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
    (paused: boolean, positionMs: number, durationMs?: number) => {
      if (!roomId) return;
      socketRef.current?.emit('sync:state', {
        roomId,
        paused,
        positionMs: Math.max(0, Math.round(positionMs)),
        durationMs: durationMs && durationMs > 0 ? Math.round(durationMs) : undefined,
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

  /** URL metadata/durationchange: advisory duration only, never DOM currentTime≈0. */
  const emitUrlDurationAdvisory = useCallback(
    (durationMs: number) => {
      if (!roomId || sourceType !== 'url') return;
      const payload = buildUrlDurationAdvisorySync({
        roomId,
        canonicalPaused: isPlaybackPausedRef.current,
        canonicalPositionMs: getLivePlaybackPositionMs(),
        durationMs,
      });
      if (!payload) return;
      socketRef.current?.emit('sync:state', payload);
    },
    [getLivePlaybackPositionMs, roomId, sourceType],
  );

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
    sourceType,
  ]);

  const registerWaiterIfNeeded = useCallback(() => {
    if (roomId) return;
    if (localStreamRef.current) return;
    if (getInviteTokenFromUrl()) return;
    if (getJoinMediaUrlFromUrl()) return;

    socketRef.current?.emit('waiter:register', {
      deviceId,
      deviceType,
    });
    setStatus('Waiter mode');
  }, [deviceId, deviceType, getInviteTokenFromUrl, getJoinMediaUrlFromUrl, roomId]);

  const getRoomActionAuthToken = useCallback(async () => {
    const response = await fetch('/api/socket-ticket', {
      method: 'POST',
      credentials: 'include',
    });
    if (response.status === 401) return undefined;
    if (!response.ok) throw new Error(`Не удалось подтвердить авторизацию (${response.status})`);
    const ticket = (await response.json() as { ticket?: string }).ticket;
    if (!ticket) throw new Error('Сервер не выдал ключ авторизации');
    return ticket;
  }, []);

  const joinByInviteToken = useCallback(
    async (token: string) => {
      if (!token.trim()) return;
      pendingJoinTokenRef.current = token.trim();
      const socket = socketRef.current;
      if (!socket?.connected || !socketReadyRef.current) {
        setStatus('Waiting for socket registration...');
        return;
      }
      let authToken: string | undefined;
      try {
        authToken = await getRoomActionAuthToken();
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : 'Не удалось подтвердить авторизацию');
        return;
      }
      socket.emit('room:join', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
        inviteToken: token.trim(),
        authToken,
      });
      setStatus('Joining room by invite token...');
    },
    [deviceId, deviceType, getRoomActionAuthToken, initialUserName, setErrorText, userName],
  );

  const createRoomForSource = useCallback(
    async (
      nextSourceType: SourceType,
      mediaUrl?: string,
      durationMs?: number,
      options?: {
        persistent?: boolean;
        deleteCode?: string;
      },
    ) => {
      let authToken: string | undefined;
      try {
        authToken = await getRoomActionAuthToken();
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : 'Не удалось подтвердить авторизацию');
        return;
      }
      socketRef.current?.emit('room:create', {
        deviceId,
        deviceType,
        userName: userName.trim() || initialUserName,
        sourceType: nextSourceType,
        mediaUrl,
        durationMs,
        persistent: options?.persistent,
        deleteCode: options?.deleteCode,
        authToken,
      });
      setStatus(`Creating room (${nextSourceType})...`);
    },
    [deviceId, deviceType, getRoomActionAuthToken, initialUserName, setErrorText, userName],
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
  const {
    localPreviewStream,
    applyLocalFileControl,
    stopLocalStream,
    startCamera,
    onPickVideoFile,
  } = useLocalMediaPublishing({
    sourceTypeRef,
    roomIdRef,
    localStreamRef,
    localVideoRef,
    urlVideoRef,
    emitSyncState,
    updateRoomSource,
    waitForVideoMetadata,
    waitForVideoCurrentData,
    tryAutoplayHiddenVideo,
    setErrorText,
    setSourceMediaUrl,
    setPreparedPlayback,
    setSourceType,
    setPlaybackDurationMs,
    setPlaybackPositionMs,
    setIsPlaybackPaused,
    setPlaybackAnchorStartedAtMs,
    setPlaybackAnchorPositionMs,
    pendingLocalFileStartupSyncRef,
  });

  useEffect(() => {
    setStreamVideoFrameVisible(false);
  }, [activeRemoteStream, localPreviewStream, sourceType]);

  const handlePlayUrl = useCallback((rawUrl: string) => {
    const nextUrl = rawUrl.trim();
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
      setPreparedPlayback(null);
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
    urlHasOpenedRef,
    urlLastProgressAtMsRef,
  ]);

  const openJoinMediaUrl = useCallback((mediaUrl: string) => {
    const nextUrl = mediaUrl.trim();
    if (!nextUrl) return;
    if (consumedJoinMediaUrlRef.current === nextUrl) return;
    consumedJoinMediaUrlRef.current = nextUrl;
    handlePlayUrl(nextUrl);
  }, [handlePlayUrl]);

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
        pendingUrlSeekRef.current = {
          targetMs: nextPositionMs,
          expiresAt: performance.now() + 8_000,
          acknowledged: false,
        };
        renderPlaybackUi(nextPositionMs);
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
      renderPlaybackUi,
      roomId,
      setUrlLoaderVisibility,
      sourcePublisherSocketId,
      sourceType,
    ],
  );

  const togglePlaybackFromSurface = useCallback(() => {
    if (!canTogglePlayback) return;
    const nextPositionMs = getLivePlaybackPositionMs();
    emitPlaybackAction(
      isPlaybackPausedRef.current ? 'play' : 'pause',
      nextPositionMs,
    );
    showPlaybackTimingOsd(nextPositionMs);
  }, [canTogglePlayback, emitPlaybackAction, getLivePlaybackPositionMs, showPlaybackTimingOsd]);

  const handlePlayerSurfaceTap = useCallback(() => {
    if (safariUrlAutoplayMutedRef.current && urlVideoRef.current) {
      safariUrlAutoplayMutedRef.current = false;
      safariUrlSoundUnlockedRef.current = true;
      setSafariUrlAutoplayMuted(false);
      setSafariUrlSoundUnlocked(true);
      urlVideoRef.current.defaultMuted = false;
      urlVideoRef.current.removeAttribute('muted');
      urlVideoRef.current.muted = isMuted;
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
        if (event.shiftKey) {
          adjustPlayerContrast(0.05);
          return;
        }
        adjustPlayerBrightness(0.05);
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (event.shiftKey) {
          adjustPlayerContrast(-0.05);
          return;
        }
        adjustPlayerBrightness(-0.05);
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
        adjustPlaybackVolume(-0.05);
        return;
      }

      if (event.code === 'Equal' || event.code === 'NumpadAdd') {
        event.preventDefault();
        adjustPlaybackVolume(0.05);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    adjustPlayerBrightness,
    adjustPlayerContrast,
    adjustPlaybackVolume,
    canSeekPlayback,
    emitPlaybackAction,
    getLivePlaybackPositionMs,
    showPlayer,
    togglePlaybackFromSurface,
  ]);

  const handleExitRoom = useCallback(() => {
    if (!roomId) return;
    setExitTransitionPending(true);
    setStatus('Leaving room...');
  }, [roomId]);

  const finishExitRoomAfterTransition = useCallback(() => {
    if (!exitTransitionPending || !roomId) return;
    stopLocalStream();
    socketRef.current?.emit('room:leave', { roomId });
  }, [exitTransitionPending, roomId, stopLocalStream]);

  const openLocalFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);
  const processPairToken = useCallback(async (pairToken: string) => {
    const response = await fetch(`/api/device-pairings/${encodeURIComponent(pairToken)}/scan`, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, ...currentDeviceMetadata() }),
    });
    const payload = await response.json().catch(() => ({})) as { action?: string; pairToken?: string; message?: string };
    if (!response.ok) { setErrorText(payload.message || 'Не удалось обработать QR-код'); return; }
    if (payload.action === 'create-room' && payload.pairToken) {
      socketRef.current?.emit('device:pair_room', { pairToken: payload.pairToken });
      setStatus('Создаём комнату между устройствами…');
      return;
    }
    if (payload.action === 'authorized-scanner') {
      window.location.reload();
      return;
    }
    setCopiedMessage('Устройство авторизуется');
  }, [deviceId, setCopiedMessage, setErrorText]);
  useEffect(() => {
    const pairToken = new URLSearchParams(window.location.search).get('pairToken');
    if (!pairToken) return;
    window.history.replaceState({}, '', withRuntimeBase('/join'));
    void processPairToken(pairToken);
  }, [processPairToken]);
  const revokeDevice = useCallback(async (targetDeviceId: string) => {
    const socket = socketRef.current;
    if (socket?.connected) {
      await socket.timeout(2000).emitWithAck('device:revoke', { deviceId: targetDeviceId }).catch(() => undefined);
    }
    const response = await fetch(`/api/devices/${encodeURIComponent(targetDeviceId)}`, { method: 'DELETE', credentials: 'include' });
    if (!response.ok) throw new Error('Не удалось отозвать сессию');
    await refreshAccountDevices();
  }, [refreshAccountDevices]);
  const {
    scannerRegionRef,
    scannerActive,
    scannerError,
    scannerLoading,
    scannerStatusText,
    scannerLastDecodedText,
    setScannerError,
    stopScanner,
    startScanner,
  } = useQrScanner({
    onPairToken: (token) => { void processPairToken(token); },
    onInviteToken: (token) => {
      joinByInviteToken(token);
    },
    onWaiterToken: (waiterToken, mode) => {
      if (roomId || mode === 'claim') {
        socketRef.current?.emit('waiter:claim', {
          waiterToken,
          roomId,
        });
        setStatus('Claiming waiter from scanned QR...');
      }
    },
  });
  const {
    copyText,
    handleShowQrDialog,
    handleSpeedDialAction,
    openQrScanner,
    speedDialActions,
  } = useRoomActions({
    dialogPush: pushDialog,
    roomId,
    roomPersistent,
    showPlayer,
    isMobileClient,
    scannerActive,
    roomInviteLink,
    inviteLinkFromUrl,
    closeControlsFab,
    getInviteTokenFromUrl,
    setCopiedMessage,
    setErrorText,
    setStatus,
    joinByInviteToken,
    createRoomForSource,
    handlePlayUrl,
    handleExitRoom: () => confirmSensitiveAction('Выйти из комнаты?', 'Вы покинете просмотр и конференцию на этом устройстве.', 'Выйти', handleExitRoom),
    startCamera,
    openLocalFilePicker,
    scannerLoading,
    scannerStatusText,
    scannerLastDecodedText,
    scannerRegionRef,
    startScanner,
    stopScanner,
    qrTitle,
    qrImageSrc,
    qrHint,
    qrLink,
    socketEmitClaimWaiter: (waiterToken, targetRoomId) => {
      socketRef.current?.emit('waiter:claim', { waiterToken, roomId: targetRoomId });
    },
  });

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
      // Duration advisory only — never seed authority from a remounted DOM clock.
      emitUrlDurationAdvisory(playbackDurationMsRef.current);
      pendingUrlStartupSyncRef.current = false;
    };

    window.setTimeout(emitInitialSync, 0);
  }, [emitUrlDurationAdvisory, isPlaybackPaused, roomId, sourceMediaUrl, sourceType]);

  useSocketLifecycle({
    enabled: true,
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
    setSourceType,
    setSourceMediaUrl,
    setPreparedPlayback,
    setSourcePublisherSocketId,
    setPlaybackDurationMs,
    setUrlAutoplayOnMount,
    webrtcLog,
    onRoomsChanged: refreshAvailableRooms,
  });

  const participantMedia = useParticipantMedia({
    socketRef,
    roomId,
    peerSocketIds: roomMemberSocketIds,
    visibleVideoPeerIds: participantVisibleVideoPeerIds,
    fullVideoPeerId: participantFullVideoPeerId,
    videoPanelVisible: participantsVisible || mobileParticipantsMode,
    largeParticipantTiles,
    receiveAudio: !participantsMutedForMe,
    pushToTalkEnabled: deviceType === 'desktop',
    onError: setErrorText,
  });
  participantSegmentTransportRef.current = participantMedia.segmentTransport;

  useEffect(() => {
    const recipeKey = urlPlaybackCacheEpoch;
    hlsSegmentStoreRef.current.clear({
      keepRecipes: recipeKey != null && hlsRecipeUrlRef.current === recipeKey,
    });
    hlsRecipeUrlRef.current = recipeKey;
    hlsSegmentStoreRef.current.configurePreparedOriginRanges(
      preparedPlayback?.effectivePlaybackUrl ?? null,
      PREPARED_SPLIT_ENABLED,
    );
  }, [urlPlaybackCacheEpoch, preparedPlayback?.effectivePlaybackUrl]);

  // Prepared ordinal-split: opt in only for signed-in prepared HLS VOD; clear on
  // source/roster/peer rollover so legacy single-seed cooperative remains default.
  useEffect(() => {
    const transport = participantMedia.segmentTransport;
    const signedInCount = preparedServePeersRef.current.size;
    const localId = socketRef.current?.id;
    const epoch = PREPARED_SPLIT_ENABLED && roomId && preparedPlayback && authUser?.id && p2pHlsMode
      ? createPreparedSplitReadyEpoch({
        roomId,
        playbackMediaUrl: preparedPlayback.playbackMediaUrl,
        renditionRevision: preparedPlayback.renditionRevision,
        fixedSeed: PREPARED_FIXED_SEED_ENABLED,
        ordinalBlock: PREPARED_ORDINAL_BLOCK_ENABLED,
        ordinalBlockShort: PREPARED_ORDINAL_BLOCK_6_ENABLED,
      })
      : null;
    const enabled = Boolean(
      epoch
      && localId
      && preparedServePeersRef.current.has(localId)
      && signedInCount === 2
      && roomMembers.length === 2
      && p2pHlsMode,
    );
    const leaseKey = enabled ? JSON.stringify([epoch, [...preparedServePeersRef.current].sort()]) : '';
    if (preparedLeaseRef.current.key !== leaseKey) {
      preparedLeaseRef.current.abort.abort();
      preparedLeaseRef.current = { key: leaseKey, abort: new AbortController() };
      // Map/revision/room/roster lifecycle resets the mutual-ready latch.
      preparedParityHealthRef.current = resetPreparedParityHealth();
    }
    const epochChanged = preparedSplitEpochRef.current !== epoch;
    preparedSplitEpochRef.current = epoch;
    preparedSplitEnabledRef.current = enabled;
    if (!enabled || epochChanged) {
      preparedSplitLocalReadyRef.current = false;
      preparedParityHealthRef.current = resetPreparedParityHealth();
    }
    const advertiseReady = enabled && preparedSplitLocalReadyRef.current;
    transport.setPreparedSplitHello({
      enabled,
      readyEpoch: advertiseReady && epoch ? epoch : null,
    });
  }, [
    authUser?.id,
    p2pHlsMode,
    participantMedia.segmentTransport,
    preparedPlayback,
    roomId,
    roomMembers,
    urlPlaybackCacheEpoch,
  ]);

  // Keep prepared leases alive while mutual ready; retire on remote ready clear.
  useEffect(() => {
    const transport = participantMedia.segmentTransport;
    if (!PREPARED_SPLIT_ENABLED || !preparedPlayback) return;
    const refreshLeases = () => {
      const key = preparedLeaseRef.current.key;
      preparedLeaseRef.current.abort.abort();
      preparedLeaseRef.current = { key, abort: new AbortController() };
    };
    let previousRemoteReady = false;
    let previousScope = '';
    const syncReady = () => {
      if (previousScope !== preparedLeaseRef.current.key) {
        previousScope = preparedLeaseRef.current.key;
        previousRemoteReady = false;
      }
      if (!preparedSplitEnabledRef.current || !preparedSplitLocalReadyRef.current) return;
      const local = socketRef.current?.id;
      const epoch = preparedSplitEpochRef.current;
      if (!local || !epoch) return;
      const remoteReady = transport.availablePreparedSplitPeers(epoch).length > 0;
      const mutualReady = remoteReady && resolvePreparedOrdinalOrigin({
        localId: local,
        signedInSocketIds: [...preparedServePeersRef.current],
        ordinal: 0,
        readyEpoch: epoch,
        readyPeerIds: transport.availablePreparedSplitPeers(epoch),
        mediaEligible: true,
        preferredOwnerId: activeMovieSeedRef.current,
      }) != null;
      if (mutualReady) {
        preparedParityHealthRef.current = notePreparedParityMutualReady(preparedParityHealthRef.current);
        previousRemoteReady = true;
      } else if (previousRemoteReady && !remoteReady) {
        // Preserve latch; invalidate leases so sticky classic seed cannot re-pin.
        preparedParityHealthRef.current = notePreparedParityRemoteReadyCleared(
          preparedParityHealthRef.current,
        );
        refreshLeases();
        previousRemoteReady = false;
      } else if (remoteReady) {
        previousRemoteReady = true;
      }
    };
    const cancel = transport.observePreparedReadiness(syncReady);
    syncReady();
    return () => { cancel(); };
  }, [
    participantMedia.segmentTransport,
    preparedPlayback,
    roomId,
    urlPlaybackCacheEpoch,
  ]);

  useEffect(() => {
    const transport = participantMedia.segmentTransport;
    transport.setProvider(roomId && sourceType === 'url'
      ? (key, options, peerSocketId) => {
        const isPreparedResource = key.startsWith(`${window.location.origin}/api/prepared-renditions/`);
        if (isPreparedResource && (!preparedPlayback
          || !preparedServePeersRef.current.has(peerSocketId)
          || !key.startsWith(new URL('./', preparedPlayback.effectivePlaybackUrl).href))) {
          return null;
        }

        let provideOptions = options;
        if (options.allowOrigin && isPreparedResource && isPreparedOriginPackageSegment(key.split('|', 1)[0] ?? '')) {
          const local = socketRef.current?.id;
          const readyEpoch = preparedSplitEpochRef.current;
          const segmentTransport = participantSegmentTransportRef.current;
          const health = preparedParityHealthRef.current;
          const splitActive = Boolean(
            preparedSplitEnabledRef.current
            && preparedSplitLocalReadyRef.current
            && local
            && readyEpoch
            && segmentTransport
            && roomPeerStartupRef.current
            && peerDiscoveryRef.current.epoch
            && resolvePreparedOrdinalOrigin({
              localId: local,
              signedInSocketIds: [...preparedServePeersRef.current],
              ordinal: 0,
              readyEpoch,
              readyPeerIds: segmentTransport.availablePreparedSplitPeers(readyEpoch),
              mediaEligible: true,
              preferredOwnerId: activeMovieSeedRef.current,
            }),
          );
          if (splitActive && local && readyEpoch && segmentTransport) {
            const store = hlsSegmentStoreRef.current;
            const admission = admitPreparedParityOrigin({
              key,
              requestedAllowOrigin: true,
              parityActive: true,
              recipe: store.lookupVerifiedPreparedRecipe(key),
              isLocalOwner: (ordinal, recipeUrl) => {
                if (!isPreparedOriginPackageSegment(recipeUrl)) return false;
                const plan = resolvePreparedOrdinalOrigin({
                  localId: local,
                  signedInSocketIds: [...preparedServePeersRef.current],
                  ordinal,
                  readyEpoch,
                  readyPeerIds: segmentTransport.availablePreparedSplitPeers(readyEpoch),
                  mediaEligible: true,
                  preferredOwnerId: activeMovieSeedRef.current,
                });
                return Boolean(plan && plan.owner === local);
              },
            });
            if (!admission.allowOrigin) {
              if (admission.reason) {
                p2pLog('prepared-split:provider-deny', { reason: admission.reason });
              }
              provideOptions = { ...options, allowOrigin: false };
            } else {
              provideOptions = {
                ...options,
                signal: AbortSignal.any([options.signal, preparedLeaseRef.current.abort.signal]),
              };
            }
          } else if (
            shouldBlockPreparedClassicSeedFallthrough({
              hadMutualReady: health.hadMutualReady,
              suspended: health.suspended,
              parityActive: false,
              preparedPackageSegment: true,
            })
          ) {
            // Post-mutual remote clear: refuse new remote-origin admissions.
            provideOptions = { ...options, allowOrigin: false };
          }
        }

        return hlsSegmentStoreRef.current.provide(key, provideOptions);
      }
      : null);
    return () => { transport.setProvider(null); };
  }, [participantMedia.segmentTransport, preparedPlayback, roomId, urlPlaybackCacheEpoch, sourceType]);

  useEffect(() => {
    if ((!participantsVisible && !mobileParticipantsMode) || !roomId) { setParticipantVisibleVideoPeerIds([]); setParticipantFullVideoPeerId(null); }
  }, [mobileParticipantsMode, participantsVisible, roomId]);

  useEffect(() => {
    localStorage.setItem(VIEWER_PREFERENCES_KEY, JSON.stringify({
      participantsVisible,
      participantsMutedForMe,
      showOtherReactions,
      largeParticipantTiles,
    }));
  }, [largeParticipantTiles, participantsMutedForMe, participantsVisible, showOtherReactions]);

  useEffect(() => {
    localStorage.setItem(MOBILE_ROOM_VIEW_KEY, JSON.stringify({
      mode: mobileRoomViewMode,
      movieMuted: mobileMovieMuted,
      movieOverlayHidden: mobileMovieOverlayHidden,
    }));
  }, [mobileMovieMuted, mobileMovieOverlayHidden, mobileRoomViewMode]);

  useEffect(() => {
    if (!mobileParticipantsMode) { setActiveSpeakerPeerId(null); return; }
    const entries = Object.entries(participantMedia.remoteStreams).filter(([, stream]) => stream.getAudioTracks().some((track) => track.readyState === 'live'));
    if (!entries.length) { setActiveSpeakerPeerId(null); return; }
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) { setActiveSpeakerPeerId(entries[0][0]); return; }
    const context = new AudioContextClass();
    const meters = entries.map(([peerId, stream]) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      return { peerId, analyser, samples: new Uint8Array(analyser.fftSize) };
    });
    const pickSpeaker = () => {
      let winner = meters[0]?.peerId ?? null;
      let winnerLevel = -1;
      meters.forEach((meter) => {
        meter.analyser.getByteTimeDomainData(meter.samples);
        const level = meter.samples.reduce((sum, value) => { const sample = (value - 128) / 128; return sum + sample * sample; }, 0) / meter.samples.length;
        if (level > winnerLevel) { winner = meter.peerId; winnerLevel = level; }
      });
      setActiveSpeakerPeerId(winner);
    };
    pickSpeaker();
    const timer = window.setInterval(pickSpeaker, 350);
    return () => { window.clearInterval(timer); void context.close(); };
  }, [mobileParticipantsMode, participantMedia.remoteStreams]);

  useEffect(() => {
    const outputVideo = participantPipVideoRef.current;
    const speakerVideo = participantSpeakerVideoRef.current;
    const selfVideo = participantSelfVideoRef.current;
    const canvas = participantPipCanvasRef.current;
    if (!outputVideo || !speakerVideo || !selfVideo || !canvas) return;
    const speakerStream = activeSpeakerPeerId ? participantMedia.remoteStreams[activeSpeakerPeerId] ?? null : participantMedia.localStream;
    speakerVideo.srcObject = speakerStream;
    selfVideo.srcObject = participantMedia.localStream;
    void speakerVideo.play().catch(() => undefined);
    void selfVideo.play().catch(() => undefined);
    const captureStream = canvas.captureStream?.bind(canvas);
    if (captureStream) {
      outputVideo.srcObject = captureStream(12);
    } else {
      outputVideo.srcObject = speakerStream;
    }
    void outputVideo.play().catch(() => undefined);
  }, [activeSpeakerPeerId, participantMedia.localStream, participantMedia.remoteStreams]);

  useEffect(() => {
    if (!mobileParticipantsMode) return;
    const canvas = participantPipCanvasRef.current;
    const speakerVideo = participantSpeakerVideoRef.current;
    const selfVideo = participantSelfVideoRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !speakerVideo || !selfVideo || !context || typeof canvas.captureStream !== 'function') return;
    const drawCover = (video: HTMLVideoElement, x: number, y: number, width: number, height: number) => {
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
      const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
      const sourceWidth = width / scale;
      const sourceHeight = height / scale;
      context.drawImage(video, (video.videoWidth - sourceWidth) / 2, (video.videoHeight - sourceHeight) / 2, sourceWidth, sourceHeight, x, y, width, height);
    };
    const draw = () => {
      context.fillStyle = '#05070b';
      context.fillRect(0, 0, canvas.width, canvas.height);
      drawCover(speakerVideo, 0, 0, canvas.width, canvas.height);
      if (selfVideo.srcObject && selfVideo.srcObject !== speakerVideo.srcObject) {
        const width = 150;
        const height = 112;
        const x = canvas.width - width - 16;
        const y = canvas.height - height - 16;
        context.save();
        context.beginPath();
        context.roundRect(x, y, width, height, 16);
        context.clip();
        drawCover(selfVideo, x, y, width, height);
        context.restore();
        context.strokeStyle = 'rgba(255,255,255,.82)';
        context.lineWidth = 3;
        context.strokeRect(x, y, width, height);
      }
    };
    draw();
    const timer = window.setInterval(draw, 1000 / 12);
    return () => window.clearInterval(timer);
  }, [activeSpeakerPeerId, mobileParticipantsMode, participantMedia.localStream]);

  useEffect(() => {
    if (!isMobileViewModeClient || !showPlayer) return;
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') return;
      void requestMobilePictureInPicture();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [isMobileViewModeClient, requestMobilePictureInPicture, showPlayer]);

  useEffect(() => {
    if (participantFullVideoPeerId && !roomMemberSocketIds.includes(participantFullVideoPeerId)) setParticipantFullVideoPeerId(null);
  }, [participantFullVideoPeerId, roomMemberSocketIds]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket || !roomId) return;
    const onReaction = (payload?: { reaction?: string; from?: string }) => {
      if (!payload?.reaction) return;
      if (!showOtherReactions && payload.from !== socket.id) return;
      const id = crypto.randomUUID();
      setFlyingReactions((current) => [...current.slice(-24), { id, reaction: payload.reaction!, left: 18 + Math.random() * 64 }]);
      window.setTimeout(() => setFlyingReactions((current) => current.filter((item) => item.id !== id)), 3000);
    };
    socket.on('room:reaction', onReaction);
    return () => { socket.off('room:reaction', onReaction); };
  }, [roomId, showOtherReactions, socketRef]);

  const sendReaction = useCallback((reaction: string) => {
    if (!roomId) return;
    socketRef.current?.emit('room:reaction', { reaction });
  }, [roomId]);

  return (
    <ThemeProvider theme={lightTheme}>
      <Box sx={{ minHeight: showPlayer ? '100dvh' : '100vh', height: showPlayer ? '100dvh' : 'auto', overflow: showPlayer ? 'hidden' : 'visible', background: appBackdropGradient }}>
      <Box
        className="top-chrome-shell"
        sx={{
          // The player has its own synchronized overlay layer. Keeping this
          // invisible 72px shell above it stole hover while the pointer moved
          // toward the profile button, making the top and bottom chrome flicker
          // in mutually exclusive states.
          display: showPlayer ? 'none' : 'block',
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          height: 72,
          zIndex: 1304,
          '&:hover .player-top-chrome': {
            transform: 'translateY(0)',
          },
        }}
      >
        <AppBar
          className="player-top-chrome"
          position="absolute"
          color="transparent"
          elevation={0}
          sx={{
            top: 0,
            left: 0,
            right: 0,
            bgcolor: 'rgba(0, 0, 0, 0.45)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            boxShadow: 'none',
            border: 'none',
            zIndex: 1302,
            transform: showPlayer && !isMobileClient ? 'translateY(-120%)' : 'translateY(0)',
            transition: 'transform 220ms ease',
            '&:hover': {
              transform: 'translateY(0)',
            },
          }}
        >
          <Toolbar sx={{ width: '100%', minHeight: '56px !important', px: '12px !important' }}>
            <WatchBrand />
            <Stack direction="row" spacing={1} sx={{ ml: 'auto' }}>
              {!showPlayer && roomOwnerActions}
              {roomId && !showPlayer && <IconButton color="inherit" onClick={() => setParticipantsVisible((visible) => !visible)} aria-label="Участники"><GroupsRoundedIcon /></IconButton>}
              {!showPlayer && <IconButton color="inherit" onClick={() => setAuthDialogOpen(true)} aria-label="Профиль">
                <Badge badgeContent={socialUnread} color="error" overlap="circular" max={99}>{authUser?.avatarUrl ? <Box component="img" src={authUser.avatarUrl} alt="" sx={{ width: 30, height: 30, borderRadius: '50%', objectFit: 'cover' }} /> : <AccountCircleRoundedIcon />}</Badge>
              </IconButton>}
            </Stack>
          </Toolbar>
        </AppBar>
      </Box>

      <Container
        maxWidth={false}
        sx={{
          py: 0,
          px: { xs: 2, md: 3 },
          minHeight: showPlayer ? '100%' : '100vh',
        }}
      >
        <Stack spacing={2.5} sx={{ minHeight: '100%' }}>
          {lobbyMounted && (
            <WatchHome
              user={authUser}
              unread={socialUnread}
              devices={accountDevices}
              rooms={availableRooms}
              clock={discoveryClock}
              qrImageSrc={qrImageSrc}
              qrLink={qrLink ?? ''}
              canScanQr={canScanQr}
              onScanQr={openQrScanner}
              onCopyQr={() => void copyText(qrLink)}
              onOpenProfile={() => setAuthDialogOpen(true)}
              onRevokeDevice={(device) => confirmSensitiveAction('Отозвать сессию?', `${device.name} будет немедленно отключено от аккаунта.`, 'Отозвать', () => revokeDevice(device.id))}
              onJoinRoom={(room) => {
                if (!room.inviteToken) return;
                replaceBrowserUrl(`/join?token=${encodeURIComponent(room.inviteToken)}`);
                joinByInviteToken(room.inviteToken);
              }}
              onTransitionEnd={() => { if (playerTransitionVisible) setLobbyMounted(false); }}
              leaving={playerTransitionVisible}
            />
          )}
          {renderLegacyLobby && lobbyMounted && (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                zIndex: playerTransitionVisible ? 1400 : 5,
                minHeight: '100vh',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                py: { xs: 9, md: 7 },
                pointerEvents: playerTransitionVisible ? 'none' : 'auto',
              }}
            >
              <Box sx={{ width: { xs: 272, sm: 420, md: '100%' }, maxWidth: { xs: 'calc(100vw - 40px)', sm: 'calc(100vw - 48px)', md: 980 }, display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(272px, 420px) minmax(320px, 520px)' }, gap: { xs: 2, md: 3 }, alignItems: { xs: 'start', md: 'stretch' }, justifyContent: 'center', mx: 'auto' }}>
              <Stack
                spacing={2}
                alignItems="center"
                sx={{
                  width: '100%',
                  maxWidth: 420,
                  boxSizing: 'border-box',
                  height: { md: '100%' },
                  animation: playerTransitionVisible
                    ? { xs: 'lobbyQrExitMobile 340ms cubic-bezier(.4,0,1,1) both', md: 'lobbyQrExitDesktop 340ms cubic-bezier(.4,0,1,1) both' }
                    : { xs: 'lobbyQrEnterMobile 340ms cubic-bezier(.22,1,.36,1) both', md: 'lobbyQrEnterDesktop 340ms cubic-bezier(.22,1,.36,1) both' },
                  willChange: 'transform, opacity',
                  '@keyframes lobbyQrEnterDesktop': { from: { opacity: 0, transform: 'translate3d(-48px,0,0)' }, to: { opacity: 1, transform: 'translate3d(0,0,0)' } },
                  '@keyframes lobbyQrExitDesktop': { from: { opacity: 1, transform: 'translate3d(0,0,0)' }, to: { opacity: 0, transform: 'translate3d(-48px,0,0)' } },
                  '@keyframes lobbyQrEnterMobile': { from: { opacity: 0, transform: 'translate3d(0,-32px,0)' }, to: { opacity: 1, transform: 'translate3d(0,0,0)' } },
                  '@keyframes lobbyQrExitMobile': { from: { opacity: 1, transform: 'translate3d(0,0,0)' }, to: { opacity: 0, transform: 'translate3d(0,-32px,0)' } },
                  '@media (prefers-reduced-motion: reduce)': { animationDuration: '1ms' },
                  justifySelf: 'center',
                  mx: 'auto',
                  px: { xs: 2, md: 2 },
                  py: { xs: 2, md: 2 },
                  borderRadius: 2,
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
                {isMobileClient && !deviceQrExpanded && !roomId ? (
                  <Button variant="contained" onClick={() => setDeviceQrExpanded(true)} startIcon={<QrCodeScannerRoundedIcon/>}>QR код этого устройства</Button>
                ) : qrImageSrc && (
                  <Box
                    component="img"
                    src={qrImageSrc}
                    alt="QR code"
                    sx={{
                      width: 'min(40vh, 40vw)',
                      height: 'min(40vh, 40vw)',
                      maxWidth: '100%',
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
                  Копировать ссылку
                </Button>
              </Stack>
              <Paper
                elevation={0}
                onAnimationEnd={() => { if (playerTransitionVisible) setLobbyMounted(false); }}
                sx={{ width: '100%', minHeight: { md: 0 }, height: { md: '100%' }, boxSizing: 'border-box', overflow: 'hidden', display: 'flex', flexDirection: 'column', animation: playerTransitionVisible ? { xs: 'lobbyRoomsExitMobile 340ms cubic-bezier(.4,0,1,1) both', md: 'lobbyRoomsExitDesktop 340ms cubic-bezier(.4,0,1,1) both' } : { xs: 'lobbyRoomsEnterMobile 340ms cubic-bezier(.22,1,.36,1) both', md: 'lobbyRoomsEnterDesktop 340ms cubic-bezier(.22,1,.36,1) both' }, willChange: 'transform, opacity', '@keyframes lobbyRoomsEnterDesktop': { from: { opacity: 0, transform: 'translate3d(48px,0,0)' }, to: { opacity: 1, transform: 'translate3d(0,0,0)' } }, '@keyframes lobbyRoomsExitDesktop': { from: { opacity: 1, transform: 'translate3d(0,0,0)' }, to: { opacity: 0, transform: 'translate3d(48px,0,0)' } }, '@keyframes lobbyRoomsEnterMobile': { from: { opacity: 0, transform: 'translate3d(0,32px,0)' }, to: { opacity: 1, transform: 'translate3d(0,0,0)' } }, '@keyframes lobbyRoomsExitMobile': { from: { opacity: 1, transform: 'translate3d(0,0,0)' }, to: { opacity: 0, transform: 'translate3d(0,32px,0)' } }, '@media (prefers-reduced-motion: reduce)': { animationDuration: '1ms' }, p: { xs: 2, sm: 1.5 }, color: '#fff', bgcolor: 'rgba(12,16,23,.66)', border: '1px solid rgba(255,255,255,.11)', borderRadius: '16px', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)', boxShadow: '0 26px 70px rgba(0,0,0,.34)' }}
              >
                {canScanQr && <Button onClick={openQrScanner} startIcon={<QrCodeScannerRoundedIcon/>} variant="outlined" sx={{ mb: 1.5, color: '#fff', borderColor: 'rgba(255,255,255,.18)' }}>Scan QR</Button>}
                {authUser && <>
                <Typography variant="h6" fontWeight={850} sx={{ px: .5, mb: 1.25 }}>Мои устройства</Typography>
                <Stack spacing={.75} sx={{ mb: 2 }}>{accountDevices.map((device) => <Stack key={device.id} direction="row" spacing={1} alignItems="center" sx={{ p: .8, borderRadius: '12px', bgcolor: 'rgba(255,255,255,.05)' }}><DeviceIcon device={device}/><Typography variant="body2" noWrap sx={{ minWidth: 0, flex: 1 }}>{device.name}</Typography>{device.id !== deviceId && <Button size="small" onClick={() => confirmSensitiveAction('Отозвать сессию?', `${device.name} будет немедленно отключено от аккаунта.`, 'Отозвать', () => revokeDevice(device.id))} sx={{ color: '#ff9ca5' }}>Отозвать</Button>}</Stack>)}</Stack>
                <Typography variant="h6" fontWeight={850} sx={{ px: .5, mb: 1.25 }}>Недавние комнаты</Typography>
                {availableRooms.length ? <Stack spacing={1} sx={{ minHeight: 0, overflowY: 'auto', pr: .25 }}>
                  {availableRooms.map((room) => {
                    const positionMs = getDiscoveryPlaybackPosition(room, discoveryClock);
                    const durationMs = Math.max(0, room.durationMs ?? 0);
                    const playing = Boolean(room.playback && !room.playback.paused);
                    const isLive = room.sourceType === 'webrtc_camera';
                    const withHours = durationMs >= 3_600_000;
                    const progress = durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;
                    const closing = room.closingAt != null;
                    return <Paper key={room.roomId} elevation={0} sx={{ position: 'relative', display: 'grid', gridTemplateColumns: { xs: '96px minmax(0,1fr)', sm: '112px minmax(0,1fr) auto' }, gap: 1.25, alignItems: 'center', p: 1, pb: 1.25, overflow: 'hidden', color: '#fff', bgcolor: 'rgba(255,255,255,.055)', border: '1px solid rgba(255,255,255,.07)', borderRadius: '12px' }}>
                    <Box sx={{ position: 'relative', width: '100%', aspectRatio: '16 / 9', bgcolor: 'rgba(0,0,0,.34)', backgroundImage: room.previewUrl ? `url(${room.previewUrl})` : 'linear-gradient(135deg, rgba(73,95,130,.28), rgba(8,10,15,.72))', backgroundSize: 'cover', backgroundPosition: 'center', borderRadius: '9px' }}>
                      <Stack direction="row" spacing={.35} alignItems="center" sx={{ position: 'absolute', right: 5, top: 5, px: .65, py: .2, borderRadius: 999, bgcolor: 'rgba(4,7,11,.72)', backdropFilter: 'blur(8px)' }}><GroupsRoundedIcon sx={{ fontSize: 14 }}/><Typography variant="caption" fontWeight={800}>{room.onlineMembers}</Typography></Stack>
                    </Box>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography fontWeight={800} noWrap>{room.ownerDisplayName || 'Моя комната'}</Typography>
                      <Typography variant="caption" sx={{ display: 'block', mt: .25, color: 'rgba(255,255,255,.52)' }}>{({ mine: 'На моём устройстве', friend: 'Комната с другом', following: 'Комната подписки', visited: 'Вы уже смотрели вместе' })[room.relationship]}</Typography>
                      <Stack direction="row" spacing={.45} alignItems="center" sx={{ mt: .45, color: playing ? '#72e8a5' : 'rgba(255,255,255,.78)' }}>
                        {playing ? <PlayArrowRoundedIcon sx={{ fontSize: 16 }} /> : <PauseRoundedIcon sx={{ fontSize: 15 }} />}
                        <Typography variant="caption" sx={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums', color: 'inherit' }}>
                          {isLive
                            ? 'Прямой эфир'
                            : durationMs > 0
                              ? `${formatPlaybackClock(positionMs, withHours)} / ${formatPlaybackClock(durationMs, withHours)}`
                              : `${formatPlaybackClock(positionMs, false)} / --:--`}
                        </Typography>
                      </Stack>
                      {room.currentDevicePresent
                        ? <Typography variant="caption" sx={{ display: 'block', mt: .75, color: '#72e8a5', fontWeight: 800 }}>Вы здесь</Typography>
                        : null}
                    </Box>
                    {!room.currentDevicePresent && (closing
                      ? <Typography variant="caption" sx={{ gridColumn: { xs: '2', sm: 'auto' }, justifySelf: 'end', color: 'rgba(255,255,255,.58)', fontWeight: 800 }}>Закрывается…</Typography>
                      : <Button
                      disabled={!room.inviteToken || closing}
                      size="small"
                      onClick={() => {
                        if (!room.inviteToken) return;
                        replaceBrowserUrl(`/join?token=${encodeURIComponent(room.inviteToken)}`);
                        joinByInviteToken(room.inviteToken);
                      }}
                      sx={{ gridColumn: { xs: '2', sm: 'auto' }, justifySelf: 'end', minWidth: 0, px: 1.25, color: '#fff', bgcolor: 'rgba(255,255,255,.09)', borderRadius: '9px' }}
                    >Войти</Button>)}
                    {!isLive && <Box sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, bgcolor: 'rgba(255,255,255,.08)' }}><Box sx={{ width: `${progress}%`, height: '100%', bgcolor: playing ? '#42d98b' : 'rgba(255,255,255,.9)', boxShadow: playing ? '0 0 9px rgba(66,217,139,.65)' : 'none', transition: playing ? 'width 1s linear' : 'width 180ms ease' }}/></Box>}
                  </Paper>})}
                </Stack> : <Typography variant="body2" sx={{ px: .5, color: 'rgba(255,255,255,.5)' }}>Сейчас доступных комнат нет</Typography>}
                </>}
              </Paper>
              </Box>
            </Box>
          )}

          <video
            ref={localVideoRef}
            playsInline
            muted
            autoPlay
            disablePictureInPicture
            disableRemotePlayback
            preload="auto"
            onLoadedMetadata={(event) => {
              const nextMs = Number.isFinite(event.currentTarget.duration)
                ? Math.max(0, event.currentTarget.duration * 1000)
                : 0;
              updatePlaybackDuration(nextMs, true);
              if (nextMs > 0) emitSyncState(event.currentTarget.paused, event.currentTarget.currentTime * 1000, nextMs);
            }}
            onDurationChange={(event) => {
              const nextMs = Number.isFinite(event.currentTarget.duration)
                ? Math.max(0, event.currentTarget.duration * 1000)
                : 0;
              updatePlaybackDuration(nextMs, true);
              if (nextMs > 0) emitSyncState(event.currentTarget.paused, event.currentTarget.currentTime * 1000, nextMs);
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
      {playerMounted && (
        <Box
          ref={playerShellRef}
          className={!isMobileClient ? 'desktop-hover-shell' : undefined}
          onPointerMove={scheduleDesktopChromeHide}
          onAnimationEnd={(event) => {
            if (event.currentTarget !== event.target || playerTransitionVisible) return;
            setPlayerMounted(false);
            finishExitRoomAfterTransition();
          }}
          sx={{ position: 'fixed', inset: 0, background: appBackdropGradient, zIndex: 1201, cursor: !isMobileClient && desktopChromeIdle ? 'none' : undefined, animation: playerTransitionVisible ? 'playerShellEnter 360ms ease both' : 'playerShellExit 320ms ease both', '@keyframes playerShellEnter': { from: { opacity: 0 }, to: { opacity: 1 } }, '@keyframes playerShellExit': { from: { opacity: 1 }, to: { opacity: 0 } }, '@media (prefers-reduced-motion: reduce)': { animationDuration: '1ms' } }}
        >
          <Stack direction="row" spacing={.8} alignItems="center" sx={{ position: 'fixed', top: 12, left: 12, zIndex: 1312, height: 40, color: '#fff', filter: 'drop-shadow(0 2px 8px rgba(0,0,0,.72))', transform: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'translateY(0)' : 'translateY(calc(-100% - 24px))', opacity: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 1 : 0, pointerEvents: 'none', transition: 'transform 220ms ease, opacity 180ms ease' }}>
            <WatchBrand transportLabel={playerTransportLabel} />
          </Stack>
          {roomId && (
            <Paper component="button" onClick={() => setRoomParticipantsOpen(true)} aria-label={isOwnRoom ? 'Ваша комната' : `Комната: ${roomOwner?.displayName || 'пользователь Watch'}`} sx={{ appearance: 'none', position: 'fixed', top: 12, right: 60, zIndex: 1311, height: 40, boxSizing: 'border-box', px: 1.1, display: 'flex', flexDirection: 'row', alignItems: 'center', gap: .65, overflow: 'hidden', cursor: 'pointer', color: '#fff', bgcolor: 'rgba(12,16,23,.62)', border: '1px solid rgba(255,255,255,.13)', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)', borderRadius: '12px', transform: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'translateY(0)' : 'translateY(calc(-100% - 24px))', opacity: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 1 : 0, pointerEvents: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'auto' : 'none', transition: 'transform 220ms ease, opacity 180ms ease, background-color 180ms ease', '&:hover': { bgcolor: 'rgba(255,255,255,.13)' }, '&:hover .room-owner-name': { maxWidth: 'min(220px, calc(100vw - 230px))', opacity: 1 } }}>
              {isOwnRoom ? <Typography variant="caption" fontWeight={750} noWrap>Ваша комната</Typography> : <>
                <Typography variant="caption" noWrap sx={{ flex: '0 0 auto', color: 'rgba(255,255,255,.68)' }}>Комната:</Typography>
                <Typography className="room-owner-name" variant="caption" noWrap sx={{ maxWidth: 0, opacity: 0, overflow: 'hidden', transition: 'max-width 220ms ease, opacity 160ms ease', color: 'rgba(255,255,255,.82)' }}>{roomOwner?.displayName || 'пользователь Watch'}</Typography>
                {roomOwner?.avatarUrl
                  ? <Box component="img" src={roomOwner.avatarUrl} alt="" sx={{ width: 26, height: 26, flex: '0 0 auto', borderRadius: '50%', objectFit: 'cover' }}/>
                  : <AccountCircleRoundedIcon sx={{ width: 26, height: 26, flex: '0 0 auto', color: 'rgba(255,255,255,.65)' }}/>
                }
              </>}
            </Paper>
          )}
          <IconButton onClick={() => setAuthDialogOpen(true)} aria-label="Профиль" sx={{ position: 'fixed', top: 12, right: 12, zIndex: 1312, width: 40, height: 40, color: '#fff', bgcolor: 'rgba(12,16,23,.58)', border: '1px solid rgba(255,255,255,.12)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', transform: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'translateY(0)' : 'translateY(calc(-100% - 24px))', opacity: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 1 : 0, pointerEvents: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'auto' : 'none', transition: 'transform 220ms ease, opacity 180ms ease', '&:hover': { bgcolor: 'rgba(255,255,255,.14)' } }}>
            <Badge badgeContent={socialUnread} color="error" overlap="circular" max={99}>{authUser?.avatarUrl ? <Box component="img" src={authUser.avatarUrl} alt="" sx={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover' }}/> : <AccountCircleRoundedIcon/>}</Badge>
          </IconButton>
          {isMobileViewModeClient && roomId && (
            <Paper
              onPointerDown={(event) => event.stopPropagation()}
              sx={{ position: 'fixed', top: { xs: 62, sm: 12 }, left: '50%', zIndex: 1314, transform: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'translate(-50%, 0)' : 'translate(-50%, calc(-100% - 24px))', opacity: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 1 : 0, pointerEvents: (isMobileClient ? bottomChromeVisible : !desktopChromeIdle) ? 'auto' : 'none', transition: 'transform 220ms ease, opacity 180ms ease', display: 'flex', alignItems: 'center', gap: .35, p: .4, maxWidth: { xs: 'calc(100vw - 24px)', sm: 'calc(100vw - 320px)' }, overflowX: 'auto', color: '#fff', bgcolor: 'rgba(12,16,23,.68)', border: '1px solid rgba(255,255,255,.12)', borderRadius: '13px', backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)' }}
              title={mobilePipStatus ?? 'В фоне браузер попробует открыть PiP выбранного режима'}
            >
              <IconButton aria-label="Видео" onClick={() => setMobileRoomViewMode('video')} size="small" sx={{ color: mobileRoomViewMode === 'video' ? '#fff' : 'rgba(255,255,255,.48)', bgcolor: mobileRoomViewMode === 'video' ? 'rgba(255,255,255,.14)' : 'transparent' }}><MovieRoundedIcon fontSize="small"/></IconButton>
              <IconButton aria-label="Участники" onClick={() => setMobileRoomViewMode('participants')} size="small" sx={{ color: mobileRoomViewMode === 'participants' ? '#fff' : 'rgba(255,255,255,.48)', bgcolor: mobileRoomViewMode === 'participants' ? 'rgba(255,255,255,.14)' : 'transparent' }}><GroupsRoundedIcon fontSize="small"/></IconButton>
              <IconButton aria-label="Картинка в картинке" onClick={() => void requestMobilePictureInPicture()} size="small" sx={{ color: 'rgba(255,255,255,.75)' }}><PictureInPictureAltRoundedIcon fontSize="small"/></IconButton>
              {mobileParticipantsMode && <>
                <IconButton aria-label={mobileMovieMuted ? 'Включить звук фильма' : 'Выключить звук фильма'} onClick={() => setMobileMovieMuted((value) => !value)} size="small" sx={{ color: mobileMovieMuted ? '#ff6570' : 'rgba(255,255,255,.75)' }}>{mobileMovieMuted ? <VolumeOffRoundedIcon fontSize="small"/> : <VolumeUpIcon fontSize="small"/>}</IconButton>
                <IconButton aria-label={mobileMovieOverlayHidden ? 'Показать фильм' : 'Скрыть фильм'} onClick={() => setMobileMovieOverlayHidden((value) => !value)} size="small" sx={{ color: mobileMovieOverlayHidden ? '#ff6570' : 'rgba(255,255,255,.75)' }}>{mobileMovieOverlayHidden ? <VisibilityOffRoundedIcon fontSize="small"/> : <VisibilityRoundedIcon fontSize="small"/>}</IconButton>
              </>}
            </Paper>
          )}
          <Box
            sx={mobileParticipantsMode ? {
              position: 'fixed', top: 62, left: 12, width: { xs: '42vw', sm: 280 }, aspectRatio: '16 / 9', zIndex: 1305,
              overflow: 'hidden', borderRadius: '12px', border: '1px solid rgba(255,255,255,.2)', boxShadow: '0 12px 36px rgba(0,0,0,.46)',
              opacity: mobileMovieOverlayHidden ? 0 : 1, visibility: mobileMovieOverlayHidden ? 'hidden' : 'visible', pointerEvents: mobileMovieOverlayHidden ? 'none' : 'auto',
              transform: mobileMovieOverlayHidden ? 'scale(.92)' : 'scale(1)', transformOrigin: 'top left', transition: 'opacity 180ms ease, transform 180ms ease, visibility 0s linear 180ms',
            } : { position: 'absolute', inset: 0 }}
          >
            {sourceType === 'url' && (
              <Box
                component="video"
                ref={urlVideoRef}
                muted={safariUrlAutoplayMuted || isMuted || (mobileParticipantsMode && mobileMovieMuted)}
                playsInline
                autoPlay={urlAutoplayOnMount}
                disablePictureInPicture={!isMobileViewModeClient}
                disableRemotePlayback
                preload="auto"
                onLoadStart={() => setUrlVideoFrameVisible(false)}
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
                  // Canonical room clock — never emit unready DOM currentTime≈0 via sync:state.
                  if (nextMs > 0) emitUrlDurationAdvisory(nextMs);
                  updateBufferedPlayback(event.currentTarget);
                  if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
                    void tryAutoplayUrlVideo(event.currentTarget);
                  }
                }}
                onDurationChange={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  const nextMs = Number.isFinite(event.currentTarget.duration)
                    ? Math.max(0, event.currentTarget.duration * 1000)
                    : 0;
                  updatePlaybackDuration(nextMs, true);
                  if (nextMs > 0) emitUrlDurationAdvisory(nextMs);
                }}
                onLoadedData={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:loadeddata');
                  urlHasOpenedRef.current = true;
                  setUrlVideoFrameVisible(true);
                  hideUrlLoaderIfPlaybackAlive();
                  updateBufferedPlayback(event.currentTarget);
                  if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
                    void tryAutoplayUrlVideo(event.currentTarget);
                  }
                }}
                onCanPlay={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:canplay');
                  if (event.currentTarget.videoWidth > 0 && event.currentTarget.videoHeight > 0) setUrlVideoFrameVisible(true);
                  hideUrlLoaderIfPlaybackAlive();
                  if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
                    void tryAutoplayUrlVideo(event.currentTarget);
                  }
                }}
                onPlaying={() => {
                  logUrlPlaybackDebug('video:event:playing');
                  setUrlVideoFrameVisible(true);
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
                onEnded={() => {
                  if (roomId && currentQueueItemId) socketRef.current?.emit('room:queue_ended', { roomId, itemId: currentQueueItemId });
                }}
                onProgress={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:progress');
                  updateBufferedPlayback(event.currentTarget);
                }}
                onTimeUpdate={(event: React.SyntheticEvent<HTMLVideoElement>) => {
                  logUrlPlaybackDebug('video:event:timeupdate');
                  const video = event.currentTarget;
                  const nextPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
                  const pending = pendingUrlSeekRef.current;
                  if (!shouldHoldUrlSeek(pending, performance.now(), { positionMs: nextPositionMs, seeking: video.seeking })) {
                    pendingUrlSeekRef.current = null;
                    playbackPositionMsRef.current = nextPositionMs;
                    renderPlaybackUi(nextPositionMs);
                  }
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
                  filter: `brightness(${playerBrightness}) contrast(${playerContrast})`,
                  cursor: canTogglePlayback ? 'pointer' : 'default',
                  opacity: urlVideoFrameVisible ? 1 : 0,
                  transition: 'opacity 320ms ease',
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
                  transition: 'opacity 260ms ease',
                  zIndex: 2,
                }}
              >
                <WatchLoader label="Preparing video..." labelRef={urlLoaderLabelRef} logoSize={92} />
              </Box>
            )}
            {sourceType === 'url' && safariUrlAutoplayMuted && !safariUrlSoundUnlocked && (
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
                muted={isMuted || (mobileParticipantsMode && mobileMovieMuted)}
                volume={playbackVolume}
                brightness={playerBrightness}
                contrast={playerContrast}
                videoRef={streamVideoRef}
                onClick={handlePlayerSurfaceTap}
                onFrameReady={() => setStreamVideoFrameVisible(true)}
                pictureInPictureEnabled={isMobileViewModeClient}
              />
            )}
            {sourceType !== 'url' && !localPreviewStream && activeRemoteStream && (
              <FullscreenStreamVideo
                stream={activeRemoteStream}
                muted={isMuted || (mobileParticipantsMode && mobileMovieMuted)}
                volume={playbackVolume}
                brightness={playerBrightness}
                contrast={playerContrast}
                videoRef={streamVideoRef}
                onClick={handlePlayerSurfaceTap}
                onFrameReady={() => setStreamVideoFrameVisible(true)}
                pictureInPictureEnabled={isMobileViewModeClient}
              />
            )}
            {sourceType !== 'url' && (localPreviewStream || activeRemoteStream) && !streamVideoFrameVisible && (
              <Box sx={{ position: 'absolute', inset: 0, zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'rgba(0,0,0,.42)', animation: 'streamLoaderFadeIn 220ms ease both', '@keyframes streamLoaderFadeIn': { from: { opacity: 0 }, to: { opacity: 1 } } }}>
                <WatchLoader label="Preparing video..." logoSize={92} />
              </Box>
            )}
            {sourceType !== 'url' && !localPreviewStream && !activeRemoteStream && (
              <Stack
                sx={{ width: '100%', height: '100%' }}
                spacing={2}
                alignItems="center"
                justifyContent="center"
              >
                <WatchLoader label={sourceType === 'none' ? 'Видео не выбрано' : 'Waiting for stream'} logoSize={156} />
              </Stack>
            )}
            {videoAdjustOsd && (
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
                  pointerEvents: 'auto',
                }}
              >
                <Stack direction="row" spacing={1.25} alignItems="center">
                  {videoAdjustOsd.kind === 'playback'
                    ? null
                    : videoAdjustOsd.kind === 'brightness'
                      ? <Brightness6Icon fontSize="small" />
                      : videoAdjustOsd.kind === 'contrast'
                        ? <TonalityIcon fontSize="small" />
                        : <VolumeUpIcon fontSize="small" />}
                  <Stack spacing={0.2}>
                    <Typography
                      variant={videoAdjustOsd.kind === 'playback' ? 'h6' : 'body2'}
                      fontWeight={800}
                      sx={{
                        lineHeight: 1.1,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {videoAdjustOsd.text}
                    </Typography>
                    {videoAdjustOsd.kind !== 'playback' && (
                      <Box
                        sx={{
                          width: 120,
                          height: 4,
                          borderRadius: 999,
                          overflow: 'hidden',
                          bgcolor: 'rgba(255,255,255,0.2)',
                        }}
                      >
                        <Box
                          sx={{
                            width: `${videoAdjustOsd.level ?? 0}%`,
                            height: '100%',
                            bgcolor: '#fff',
                          }}
                        />
                      </Box>
                    )}
                  </Stack>
                </Stack>
              </Paper>
            )}
          </Box>
          {(participantsVisible || mobileParticipantsMode) && roomId && (
            <ParticipantStrip
              peerIds={roomMemberSocketIds}
              members={roomMembers}
              localSocketId={socketRef.current?.id ?? null}
              localAvatarUrl={authUser?.avatarUrl ?? null}
              localStream={participantMedia.localStream}
              remoteStreams={participantMedia.remoteStreams}
              remoteCameraEnabled={participantMedia.remoteCameraEnabled}
              peerTransports={participantMedia.peerTransports}
              localVideoTransport={participantMedia.localVideoTransport}
              cameraEnabled={participantMedia.cameraEnabled}
              microphoneEnabled={participantMedia.microphoneEnabled}
              microphonePermissionGranted={participantMedia.microphonePermissionGranted}
              pushToTalkActive={participantMedia.pushToTalkActive}
              showPushToTalkHint={deviceType === 'desktop'}
              mutedForMe={participantsMutedForMe}
              largeTiles={largeParticipantTiles}
              fullVideoPeerId={participantFullVideoPeerId}
              controlsVisible={isMobileClient ? bottomChromeVisible : !desktopChromeIdle}
              fullScreen={mobileParticipantsMode}
              onVisibleVideoPeersChange={setParticipantVisibleVideoPeerIds}
              onFullVideoPeerChange={setParticipantFullVideoPeerId}
              onLargeTilesChange={setLargeParticipantTiles}
              onCameraToggle={() => void participantMedia.setCamera(!participantMedia.cameraEnabled)}
              onMicrophoneToggle={() => void participantMedia.setMicrophone(!participantMedia.microphoneEnabled)}
              onMuteAllToggle={() => setParticipantsMutedForMe((muted) => !muted)}
            />
          )}
          {isMobileViewModeClient && roomId && (
            <Box aria-hidden="true" sx={{ position: 'fixed', width: 2, height: 2, left: 0, bottom: 0, opacity: .001, pointerEvents: 'none', overflow: 'hidden' }}>
              <video ref={participantPipVideoRef} autoPlay playsInline muted disableRemotePlayback style={{ width: 2, height: 2 }}/>
              <video ref={participantSpeakerVideoRef} autoPlay playsInline muted style={{ width: 2, height: 2 }}/>
              <video ref={participantSelfVideoRef} autoPlay playsInline muted style={{ width: 2, height: 2 }}/>
              <canvas ref={participantPipCanvasRef} width={640} height={360} style={{ width: 2, height: 2 }}/>
            </Box>
          )}
          <PlayerBottomChrome
            visible={isMobileClient ? bottomChromeVisible : !desktopChromeIdle}
            controlsFabOpen={controlsFabOpen}
            desktopHoverEnabled={!isMobileClient && !desktopChromeIdle}
            forceHidden={!isMobileClient && desktopChromeIdle}
            qrTitle={qrTitle}
            qrImageSrc={qrImageSrc}
            qrHint={qrHint}
            canTransport={canTransport}
            isPlaybackPaused={isPlaybackPaused}
            sliderMaxSeconds={sliderMaxSeconds}
            playbackPositionMs={playbackPositionMs}
            playbackBufferedMs={playbackBufferedMs}
            playbackPositionLabel={playbackPositionLabel}
            playbackDurationLabel={playbackDurationLabel}
            isMuted={isMuted}
            playbackVolume={playbackVolume}
            hasQualitySelector={hasQualitySelector}
            hasAudioSelector={hasAudioSelector}
            isPlayerFullscreen={isPlayerFullscreen}
            playbackLabelRef={playbackLabelRef}
            playbackSliderRef={playbackSliderRef}
            onQrClick={handleShowQrDialog}
            onControlsFabOpenChange={setControlsFabOpen}
            speedDialActions={speedDialActions}
            onSpeedDialAction={handleSpeedDialAction}
            onTransportToggle={() => {
              const nextPositionMs = getLivePlaybackPositionMs();
              emitPlaybackAction(isPlaybackPaused ? 'play' : 'pause', nextPositionMs);
              showPlaybackTimingOsd(nextPositionMs);
            }}
            onSeekPointerDown={() => {
              isSliderDraggingRef.current = true;
            }}
            onSeekPointerUp={(event) => {
              isSliderDraggingRef.current = false;
              const nextMs = Math.max(0, Number(event.currentTarget.value || '0') * 1000);
              playbackPositionMsRef.current = nextMs;
              setPlaybackPositionMs(nextMs);
              renderPlaybackUi(nextMs);
              emitPlaybackAction('seek', nextMs);
              showPlaybackTimingOsd(nextMs);
            }}
            onSeekChange={(event) => {
              isSliderDraggingRef.current = true;
              const nextMs = Math.max(0, Number(event.currentTarget.value || '0') * 1000);
              renderPlaybackUi(nextMs);
              showPlaybackTimingOsd(nextMs);
            }}
            onSeekBlur={(event) => {
              if (!isSliderDraggingRef.current) return;
              isSliderDraggingRef.current = false;
              const nextMs = Math.max(0, Number(event.currentTarget.value || '0') * 1000);
              playbackPositionMsRef.current = nextMs;
              setPlaybackPositionMs(nextMs);
              renderPlaybackUi(nextMs);
              emitPlaybackAction('seek', nextMs);
              showPlaybackTimingOsd(nextMs);
            }}
            onMuteToggle={togglePlaybackMute}
            onVolumeChange={(event) => {
              applyPlaybackVolume(Number(event.currentTarget.value || '0') / 100);
            }}
            onQualityMenuOpen={(event) => setQualityMenuAnchor(event.currentTarget)}
            onAudioMenuOpen={(event) => setAudioMenuAnchor(event.currentTarget)}
            onFullscreenToggle={() => {
              void togglePlayerFullscreen();
            }}
            onParticipantsToggle={() => setParticipantsVisible((visible) => !visible)}
            participantsVisible={participantsVisible}
            reactionsEnabled={Boolean(roomId)}
            showOtherReactions={showOtherReactions}
            onShowOtherReactionsChange={setShowOtherReactions}
            onReaction={sendReaction}
            onChromeInteractionStart={holdDesktopChrome}
            onChromeInteractionEnd={releaseDesktopChrome}
          />
          <RoomReactions items={flyingReactions}/>
        </Box>
      )}
      {roomId && <ParticipantAudio peerIds={roomMemberSocketIds} remoteStreams={participantMedia.remoteStreams} muted={participantsMutedForMe}/>}
      <RoomParticipantsDialog
        open={roomParticipantsOpen}
        onClose={() => setRoomParticipantsOpen(false)}
        members={roomMembers}
        currentUser={authUser}
        localSocketId={socketRef.current?.id}
        queue={roomQueue}
        currentQueueItemId={currentQueueItemId}
        canManageQueue={['owner', 'admin'].includes(roomMembers.find((member) => member.socketId === socketRef.current?.id)?.role ?? '')}
        canManageAdmins={roomMembers.find((member) => member.socketId === socketRef.current?.id)?.role === 'owner'}
        onSetAdmin={(userId, admin) => socketRef.current?.emit('room:role_set', { roomId, userId, admin })}
        onKick={(socketId) => socketRef.current?.emit('room:kick', { roomId, socketId })}
        onQueueAdd={(mediaUrl) => socketRef.current?.emit('room:queue_add', { roomId, mediaUrl })}
        onQueueUpdate={(itemId, mediaUrl) => socketRef.current?.emit('room:queue_update', { roomId, itemId, mediaUrl })}
        onQueueRemove={(itemId) => socketRef.current?.emit('room:queue_remove', { roomId, itemId })}
        onQueueReorder={(itemIds) => socketRef.current?.emit('room:queue_reorder', { roomId, itemIds })}
        onQueueSelect={(itemId) => socketRef.current?.emit('room:queue_select', { roomId, itemId })}
      />
      <AuthProfileDialog
        open={authDialogOpen}
        onClose={() => setAuthDialogOpen(false)}
        user={authUser}
        onUserChange={setAuthUser}
        onNavigate={replaceBrowserUrl}
        onUnreadChange={setSocialUnread}
        onScanQr={openQrScanner}
        onRevokeDevice={revokeDevice}
      />
      <input ref={fileInputRef} hidden type="file" accept="video/*" onChange={onPickVideoFile} />
      {!showPlayer && (!roomId || roomPersistent) && (
        <ControlsSpeedDial
          visible
          open={controlsFabOpen}
          onOpenChange={setControlsFabOpen}
          actions={speedDialActions}
          onAction={handleSpeedDialAction}
        />
      )}
      <AppOverlays
        selectedQualityLevel={selectedQualityLevel}
        qualityOptions={qualityOptions}
        selectedAudioTrackIndex={selectedAudioTrackIndex}
        audioTrackOptions={audioTrackOptions}
        scannerError={scannerError}
        onSelectQualityLevel={onSelectQualityLevel}
        onSelectAudioTrack={onSelectAudioTrack}
        clearScannerError={() => setScannerError(null)}
      />
      <GlassConfirmDialog request={confirmation} onClose={() => setConfirmation(null)}/>
      </Box>
    </ThemeProvider>
  );
};

export default Web;
