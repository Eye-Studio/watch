import { useCallback, useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import type { MediaInfo, MediaPlayerClass, Representation } from 'dashjs';
import type { AudioTrackOption, QualityOption, SourceType } from '../types/watch';
import { formatQualityLabel } from '../utils/watch';
import { getConfiguredPreparedOriginRangePlaylist } from '../media/preparedOriginRange';
import {
  createHlsSegmentRequest,
  createPeerHlsFragmentLoader,
  createPublishingHlsPlaylistLoader,
  FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS,
  fetchFixedSeedSharedRemoteOwnerPrefetch,
  fetchPreparedSuccessorPrefetchPeer,
  fixedSeedLocalOriginDemandProvideOptions,
  HlsSegmentStore,
  isFixedSeedContiguousTipAdmissionUrgent,
  isFixedSeedSharedPrefetchFragmentHandled,
  isPreparedLoadingSuccessorPrefetchEligible,
  isPreparedNextFragmentPrefetchEnabled,
  selectExactNextMediaFragment,
  selectFixedSeedContiguousTipAdmissionFragment,
  selectFixedSeedSharedForwardPrefetchFragments,
  selectShortBlockIdleOriginBlockHeadCandidate,
  shouldAdmitPreparedContiguousTipHole,
  shouldArmPreparedContiguousTipAdmission,
  shouldChainPreparedContiguousTipRefill,
  shouldDeferLocalFixedSeedWarmProvide,
  shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill,
  trustedHlsMediaOrdinal,
  type CachedHlsSegment,
  type HlsPeerMode,
  type HlsPeerTransport,
} from '../media/p2pHls';


/** Active media URL is the prepared package playback URL. */
export function isPreparedUrlPlaybackSource(
  sourceMediaUrl: string | null | undefined,
  preparedPlaybackUrl: string | null | undefined,
): boolean {
  return Boolean(preparedPlaybackUrl && sourceMediaUrl && sourceMediaUrl === preparedPlaybackUrl);
}

/**
 * Latch peer mode for one decoder/cache/request-ownership session.
 * Prepared: capture current mode (default peer when transport exists) so derived
 * seed/peer/badge churn does not rebuild the loader.
 * Non-prepared: pass through live hlsPeerMode (effect still depends on it).
 */
export function resolvePeerModeForUrlPlaybackSession(args: {
  prepared: boolean;
  hlsPeerMode: HlsPeerMode | undefined;
  hasPeerTransport: boolean;
}): HlsPeerMode | undefined {
  if (!args.prepared) return args.hlsPeerMode;
  if (args.hlsPeerMode) return args.hlsPeerMode;
  return args.hasPeerTransport ? 'peer' : undefined;
}

/**
 * Source-init effect dependency for peer mode. Prepared sessions use a stable
 * token; non-prepared keeps live mode remount semantics.
 */
export function urlPlaybackPeerModeEffectKey(args: {
  prepared: boolean;
  hlsPeerMode: HlsPeerMode | undefined;
}): HlsPeerMode | 'prepared' | 'off' {
  if (args.prepared) return 'prepared';
  return args.hlsPeerMode ?? 'off';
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

interface UseUrlPlaybackOptions {
  roomId: string | null;
  sourceType: SourceType | null;
  sourceMediaUrl: string | null;
  /** Absolute prepared playback URL when the room projects a prepared package. */
  preparedPlaybackUrl?: string | null;
  /** When set, remount/transport epoch follows this (same-URL revision bumps). */
  mediaCacheEpoch?: string | null;
  playbackPositionMs: number;
  isPlaybackPaused: boolean;
  isSafariClient: boolean;
  playerMounted: boolean;
  roomIdRef: React.RefObject<string | null> | { current: string | null };
  sourceTypeRef: React.RefObject<SourceType | null> | { current: SourceType | null };
  sourceMediaUrlRef: React.RefObject<string | null> | { current: string | null };
  urlVideoRef: React.RefObject<HTMLVideoElement | null>;
  isPlaybackPausedRef: React.RefObject<boolean> | { current: boolean };
  playbackPositionMsRef: React.RefObject<number> | { current: number };
  safariUrlAutoplayMutedRef: React.RefObject<boolean> | { current: boolean };
  safariUrlSoundUnlockedRef: React.RefObject<boolean> | { current: boolean };
  pendingUrlAutoplayRef: React.RefObject<boolean> | { current: boolean };
  urlHasOpenedRef: React.RefObject<boolean> | { current: boolean };
  maybeShowUrlBufferingLoader: (label?: string) => void;
  setUrlLoaderVisibility: (visible: boolean, label?: string, delayMs?: number) => void;
  setSafariUrlAutoplayMuted: (value: boolean) => void;
  setErrorText: (value: string | null) => void;
  closeQualityMenu: () => void;
  closeAudioMenu: () => void;
  hlsPeerMode?: HlsPeerMode;
  hlsPeerTransport?: HlsPeerTransport | null;
  hlsSegmentStore?: HlsSegmentStore;
}

export const useUrlPlayback = ({
  roomId,
  sourceType,
  sourceMediaUrl,
  preparedPlaybackUrl = null,
  mediaCacheEpoch = null,
  playbackPositionMs,
  isPlaybackPaused,
  isSafariClient,
  playerMounted,
  roomIdRef,
  sourceMediaUrlRef,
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
  hlsPeerMode,
  hlsPeerTransport,
  hlsSegmentStore,
}: UseUrlPlaybackOptions) => {
  const transportEpoch = mediaCacheEpoch ?? sourceMediaUrl;
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([]);
  const [selectedQualityLevel, setSelectedQualityLevel] = useState(-1);
  const [audioTrackOptions, setAudioTrackOptions] = useState<AudioTrackOption[]>([]);
  const [selectedAudioTrackIndex, setSelectedAudioTrackIndex] = useState(0);
  const [activeHlsTransport, setActiveHlsTransport] = useState<'origin' | 'peer' | null>(null);

  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<MediaPlayerClass | null>(null);
  const dashRepresentationsRef = useRef<Representation[]>([]);
  const dashAudioTracksRef = useRef<MediaInfo[]>([]);
  const dashAutoQualityRef = useRef(true);
  const usingNativeAudioTracksRef = useRef(false);
  const corsDisabledSourcesRef = useRef(new Set<string>());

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
    const dash = dashRef.current;
    if (dash) {
      dash.destroy();
      dashRef.current = null;
    }
    dashRepresentationsRef.current = [];
    dashAudioTracksRef.current = [];
    dashAutoQualityRef.current = true;
  }, []);

  const onSelectQualityLevel = useCallback((level: number) => {
    setSelectedQualityLevel(level);
    const hls = hlsRef.current;
    if (hls) {
      hls.currentLevel = level;
    } else {
      const dash = dashRef.current;
      if (dash) {
        dashAutoQualityRef.current = level === -1;
        dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: level === -1 } } } });
        const representation = dashRepresentationsRef.current[level];
        if (representation) {
          dash.setRepresentationForTypeById('video', representation.id, true);
        }
      }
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
    const dash = dashRef.current;
    const dashTrack = dashAudioTracksRef.current[trackIndex];
    if (dash && dashTrack) {
      dash.setCurrentTrack(dashTrack);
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
  }, [closeAudioMenu, urlVideoRef]);

  const logUrlPlaybackDebug = useCallback((step: string, details?: Record<string, unknown>) => {
    void step; void details;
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
  }, [
    isSafariClient,
    logUrlPlaybackDebug,
    safariUrlAutoplayMutedRef,
    safariUrlSoundUnlockedRef,
    setSafariUrlAutoplayMuted,
    waitForVideoCurrentData,
  ]);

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

  const applyPlaybackToUrlVideo = useCallback((positionMs: number, paused: boolean, exactSeek = false) => {
    const video = urlVideoRef.current;
    if (!video) return;
    const nextTimeSec = Math.max(0, positionMs / 1000);
    const currentTimeSec = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const seekDeltaSec = Math.abs(currentTimeSec - nextTimeSec);

    if (exactSeek || paused || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || seekDeltaSec > 1.2) {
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
  }, [tryAutoplayUrlVideo, urlVideoRef]);

  const preparedSourceActive = isPreparedUrlPlaybackSource(sourceMediaUrl, preparedPlaybackUrl);
  const peerModeEffectKey = urlPlaybackPeerModeEffectKey({
    prepared: preparedSourceActive,
    hlsPeerMode,
  });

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
    // Prepared URL/HLS: latch peer mode for this decoder/cache session so derived
    // seed/peer updates do not remount ownership. Non-prepared keeps live mode.
    const preparedSource = isPreparedUrlPlaybackSource(sourceMediaUrl, preparedPlaybackUrl);
    const peerModeForSession = resolvePeerModeForUrlPlaybackSession({
      prepared: preparedSource,
      hlsPeerMode,
      hasPeerTransport: Boolean(hlsPeerTransport),
    });
    const useCorsMedia = !corsDisabledSourcesRef.current.has(sourceMediaUrl);
    if (useCorsMedia) video.crossOrigin = 'anonymous';
    else video.removeAttribute('crossorigin');
    const isDashSource = (() => {
      try {
        return new URL(sourceMediaUrl, window.location.href).pathname.toLowerCase().endsWith('.mpd');
      } catch {
        return sourceMediaUrl.split(/[?#]/, 1)[0]?.toLowerCase().endsWith('.mpd') ?? false;
      }
    })();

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
      setActiveHlsTransport(null);
      cleanupHlsPlayer();
      clearPlaybackVariantOptions();
      usingNativeAudioTracksRef.current = false;

      const HlsModule = await import('hls.js').catch(() => null);
      const HlsCtor = HlsModule?.default;
      if (cancelled || !HlsCtor) {
        return;
      }

      if (HlsCtor.isSupported()) {
        const activePeerMode = peerModeForSession;
        const preparedPlayback = Boolean(activePeerMode && preparedSource);
        const canLoadOrigin = (url: string) => {
          if (url === sourceMediaUrl || hlsSegmentStore?.isOriginResource(url)) return true;
          try {
            const base = new URL(url);
            for (const name of ['_HLS_msn', '_HLS_part', '_HLS_skip']) {
              const suffix = new RegExp(`([?&])${name}=[^&]*(?=&|$)`);
              base.search = base.search
                .replace(suffix, '$1')
                .replace(/&&+/g, '&')
                .replace(/^[?]&/, '?')
                .replace(/[?&]$/, '');
            }
            return base.href === sourceMediaUrl || hlsSegmentStore?.isOriginResource(base.href) === true;
          } catch {
            return false;
          }
        };
        const playlistLoader = hlsSegmentStore
          ? createPublishingHlsPlaylistLoader(
            HlsCtor.DefaultConfig.loader as Parameters<typeof createPublishingHlsPlaylistLoader>[0],
            hlsSegmentStore,
            activePeerMode === 'peer' ? hlsPeerTransport ?? undefined : undefined,
            activePeerMode === 'peer' ? canLoadOrigin : undefined,
          )
          : undefined;
        const peerFragmentLoader = activePeerMode && hlsPeerTransport
          ? createPeerHlsFragmentLoader({
            mode: activePeerMode,
            transport: hlsPeerTransport,
            store: hlsSegmentStore ?? new HlsSegmentStore({ retentionSeconds: 30 }),
            originLoader: HlsCtor.DefaultConfig.loader as unknown as Parameters<
              typeof createPeerHlsFragmentLoader
            >[0]['originLoader'],
            onTransportChange: setActiveHlsTransport,
            canLoadOrigin: activePeerMode === 'peer' ? canLoadOrigin : undefined,
            preparedPlaybackReserve: url => {
              if (!isPreparedNextFragmentPrefetchEnabled()
                || !preparedPlayback || cancelled || hlsRef.current !== hls || video.paused || video.seeking
                || roomIdRef.current !== roomId || sourceMediaUrl !== sourceMediaUrlRef.current
                || sourceMediaUrl !== getConfiguredPreparedOriginRangePlaylist()
                || !urlHasOpenedRef.current || !canLoadOrigin(url)) return null;
              const playheadSeconds = video.currentTime;
              const buffered = video.buffered;
              for (let i = 0; i < buffered.length; i++) {
                if (buffered.start(i) <= playheadSeconds && buffered.end(i) >= playheadSeconds) {
                  return { playheadSeconds, bufferedThroughSeconds: buffered.end(i) };
                }
              }
              return null;
            },
          })
          : undefined;
        const forwardBufferSeconds = preparedPlayback && isPreparedNextFragmentPrefetchEnabled() ? 60 : activePeerMode ? 45 : 30;
        const hls = new HlsCtor({
          capLevelToPlayerSize: !activePeerMode,
          enableWorker: true,
          maxBufferLength: forwardBufferSeconds,
          maxMaxBufferLength: activePeerMode ? 90 : 60,
          startPosition: Math.max(0, playbackPositionMsRef.current / 1_000),
          ...(activePeerMode ? { startLevel: 0 } : {}),
          ...(peerFragmentLoader ? { fLoader: peerFragmentLoader } : {}),
          ...(playlistLoader ? { pLoader: playlistLoader } : {}),
        });
        // Peer transport changes delivery path, not ABR selection.
        hlsRef.current = hls;
        logUrlPlaybackDebug('hls:attach');
        hls.attachMedia(video);
        hls.on(HlsCtor.Events.MEDIA_ATTACHED, () => {
          logUrlPlaybackDebug('hls:media-attached');
          setUrlLoaderVisibility(true, 'Preparing video...');
          logUrlPlaybackDebug('hls:load-source');
          hls.loadSource(sourceMediaUrl);
        });
        const registerFragments = (fragments: ReadonlyArray<import('hls.js').Fragment>) => {
          if (cancelled || hlsRef.current !== hls || !hlsSegmentStore) return;
          for (const frag of fragments) {
            for (const item of [frag.initSegment, frag]) {
              if (!item?.url || (activePeerMode === 'peer' && !canLoadOrigin(item.url))) continue;
              const request = createHlsSegmentRequest({
                url: item.url,
                rangeStart: item.byteRangeStartOffset,
                rangeEnd: item.byteRangeEndOffset,
              });
              const mediaOrdinal = trustedHlsMediaOrdinal(item.sn);
              hlsSegmentStore.register({
                ...request,
                mediaStartSeconds: item.start,
                mediaDurationSeconds: item.duration,
                isInitializationSegment: item.sn === 'initSegment',
                ...(mediaOrdinal != null ? { mediaOrdinal } : {}),
              });
            }
          }
        };
        let prefetch: AbortController | null = null;
        let nextFragPrefetch: AbortController | null = null;
        let tipAdmissionInFlight: AbortController | null = null;
        const cancelPrefetch = () => {
          prefetch?.abort();
          prefetch = null;
          nextFragPrefetch?.abort();
          nextFragPrefetch = null;
          // Seek/dispose must abort tip admission so completion-driven block6
          // refill cannot continue against a stale playhead.
          tipAdmissionInFlight?.abort();
          tipAdmissionInFlight = null;
        };
        const samplePreparedSuccessorReserve = (): { playheadSeconds: number; bufferedThroughSeconds: number } | null => {
          if (cancelled || hlsRef.current !== hls || video.paused || video.seeking || !urlHasOpenedRef.current) {
            return null;
          }
          const playheadSeconds = video.currentTime;
          const buffered = video.buffered;
          for (let i = 0; i < buffered.length; i++) {
            if (buffered.start(i) <= playheadSeconds && buffered.end(i) >= playheadSeconds) {
              return { playheadSeconds, bufferedThroughSeconds: buffered.end(i) };
            }
          }
          return null;
        };
        const sampleContiguousBufferedThrough = (): number | null => {
          if (cancelled || hlsRef.current !== hls || video.seeking || !urlHasOpenedRef.current) {
            return null;
          }
          const playheadSeconds = video.currentTime;
          const buffered = video.buffered;
          for (let i = 0; i < buffered.length; i++) {
            if (buffered.start(i) <= playheadSeconds && buffered.end(i) >= playheadSeconds) {
              return buffered.end(i);
            }
          }
          return null;
        };
        const warmFragments = (details: import('hls.js').LevelDetails | undefined) => {
          if (cancelled || hlsRef.current !== hls || !details || details.live || !hlsSegmentStore || !activePeerMode || prefetch) return;
          const position = urlHasOpenedRef.current ? video.currentTime : playbackPositionMsRef.current / 1_000;
          const bufferedThrough = sampleContiguousBufferedThrough();
          const sharedFixed = hlsSegmentStore.isFixedSeedSharedPrefetch();
          const candidates = sharedFixed
            ? selectFixedSeedSharedForwardPrefetchFragments(details.fragments, {
              playheadSeconds: position,
              bufferedThroughSeconds: bufferedThrough ?? undefined,
              forwardWindowSeconds: forwardBufferSeconds,
              isPresent: fragment => {
                const ownership = hlsPeerTransport?.cooperativeOrigin?.(fragment.sn, fragment.url) ?? null;
                const request = createHlsSegmentRequest({
                  url: fragment.url,
                  rangeStart: fragment.rangeStart,
                  rangeEnd: fragment.rangeEnd,
                });
                return isFixedSeedSharedPrefetchFragmentHandled({
                  ownership,
                  canLoadOrigin: activePeerMode !== 'peer' || canLoadOrigin(fragment.url),
                  alreadyQueued: hlsSegmentStore.hasFragmentOrOriginJob(request.key),
                });
              },
            }).map(fragment => {
              const request = createHlsSegmentRequest({
                url: fragment.url,
                rangeStart: fragment.rangeStart,
                rangeEnd: fragment.rangeEnd,
              });
              return { request, ordinal: fragment.sn, shortBlockIdleSlot: false as const };
            })
            : (() => {
              // Proven ordinary mutual local warm (playhead+1…+45) — keep untouched.
              const ordinary = details.fragments.flatMap(fragment => {
                if (typeof fragment.sn !== 'number' || fragment.start <= position + 1 || fragment.start >= position + 45
                  || hlsPeerTransport?.cooperativeOrigin?.(fragment.sn, fragment.url) !== 'local'
                  || (activePeerMode === 'peer' && !canLoadOrigin(fragment.url))) return [];
                const request = createHlsSegmentRequest({
                  url: fragment.url,
                  rangeStart: fragment.byteRangeStartOffset,
                  rangeEnd: fragment.byteRangeEndOffset,
                });
                return hlsSegmentStore.hasFragmentOrOriginJob(request.key)
                  ? []
                  : [{ request, ordinal: fragment.sn, shortBlockIdleSlot: false as const }];
              }).slice(0, 2);
              // Six-block only: at most one next local-owned block-head beyond 45
              // within prepared 60s when remote tip leaves an idle origin slot.
              // Yields to urgent tip / pending admitted fill / movie egress congestion.
              // Do not copy rejected tip→+60 dual past-hole warm (ad87e61).
              const tipUrgent = bufferedThrough != null && isFixedSeedContiguousTipAdmissionUrgent({
                playheadSeconds: position,
                bufferedThroughSeconds: bufferedThrough,
              });
              const pendingAdmittedOwnerFill = hlsSegmentStore.hasPendingAdmittedOwnerFill()
                || tipAdmissionInFlight != null;
              const blockHead = selectShortBlockIdleOriginBlockHeadCandidate(details.fragments, {
                playheadSeconds: position,
                bufferedThroughSeconds: bufferedThrough ?? undefined,
                forwardWindowSeconds: forwardBufferSeconds,
                blockSize: hlsPeerTransport?.mutualPreparedBlockSize?.() ?? null,
                ownershipOf: sn => hlsPeerTransport?.cooperativeOrigin?.(sn) ?? null,
                isLocalOwnedMissing: fragment => {
                  if (hlsPeerTransport?.cooperativeOrigin?.(fragment.sn, fragment.url) !== 'local') {
                    return false;
                  }
                  if (activePeerMode === 'peer' && !canLoadOrigin(fragment.url)) return false;
                  const request = createHlsSegmentRequest({
                    url: fragment.url,
                    rangeStart: fragment.rangeStart,
                    rangeEnd: fragment.rangeEnd,
                  });
                  return !hlsSegmentStore.hasFragmentOrOriginJob(request.key);
                },
                tipUrgent,
                pendingAdmittedOwnerFill,
                movieOutboundCongested: hlsPeerTransport?.isMovieOutboundCongested?.() === true,
                ordinaryLocalWarmCount: ordinary.length,
              });
              if (!blockHead) return ordinary;
              const request = createHlsSegmentRequest({
                url: blockHead.url,
                rangeStart: blockHead.rangeStart,
                rangeEnd: blockHead.rangeEnd,
              });
              return [
                ...ordinary,
                { request, ordinal: blockHead.sn, shortBlockIdleSlot: true as const },
              ];
            })();
          if (candidates.length === 0) return;
          const job = new AbortController();
          prefetch = job;
          const transport = hlsPeerTransport;
          void (async () => {
            await Promise.allSettled(candidates.map(async ({ request, ordinal, shortBlockIdleSlot }) => {
              if (job.signal.aborted || cancelled || hlsRef.current !== hls) return;
              const ownership = transport?.cooperativeOrigin?.(ordinal, request.url) ?? null;
              if (ownership === 'local') {
                // Speculative fixed-seed local warm: yield while playing with healthy
                // reserve + congested movie DC, and while tip/peer admitted fills
                // already own the shared origin queue. Decoder/fLoader and tip
                // admission stay ungated; remote owner fills stay ungated.
                const bufferedThroughNow = sampleContiguousBufferedThrough();
                if (shouldDeferLocalFixedSeedWarmProvide({
                  playing: !video.paused,
                  fixedSeedSharedPrefetch: sharedFixed,
                  ownership,
                  reserve: bufferedThroughNow != null
                    ? { playheadSeconds: video.currentTime, bufferedThroughSeconds: bufferedThroughNow }
                    : null,
                  movieOutboundCongested: transport?.isMovieOutboundCongested?.() === true,
                })) {
                  return;
                }
                // Sole-seed: do not occupy dual CDN while tip or peer admitted fills
                // already need the shared origin queue (half-duplex tip starvation).
                if (
                  sharedFixed
                  && (tipAdmissionInFlight != null || hlsSegmentStore.hasPendingAdmittedOwnerFill())
                ) {
                  return;
                }
                // Short-block idle-slot head: re-check yield gates at provide time.
                if (shortBlockIdleSlot) {
                  const tipUrgentNow = bufferedThroughNow != null && isFixedSeedContiguousTipAdmissionUrgent({
                    playheadSeconds: video.currentTime,
                    bufferedThroughSeconds: bufferedThroughNow,
                  });
                  if (
                    tipUrgentNow
                    || hlsSegmentStore.hasPendingAdmittedOwnerFill()
                    || tipAdmissionInFlight != null
                    || transport?.isMovieOutboundCongested?.() === true
                  ) {
                    return;
                  }
                }
                // Fixed-seed warm joins the shared waitlist with tip/peer deadlines;
                // ordinary mutual warm stays deadline-less (capacity=1 peer pressure).
                await hlsSegmentStore.provide(
                  request.key,
                  sharedFixed
                    ? fixedSeedLocalOriginDemandProvideOptions({ signal: job.signal, kind: 'warm' })
                    : { allowOrigin: true, signal: job.signal, onPending: () => {} },
                );
                return;
              }
              if (ownership !== 'remote' || !transport?.requestCooperativeSegment) return;
              const data = await hlsSegmentStore.acquirePeer(
                request.key,
                job.signal,
                jobSignal => fetchFixedSeedSharedRemoteOwnerPrefetch(transport, request, ordinal, jobSignal),
              );
              if (job.signal.aborted || cancelled || hlsRef.current !== hls || !data?.byteLength) return;
              if (hlsSegmentStore.get(request.key)) return;
              const detailsNow = hls.levels[hls.loadLevel]?.details ?? details;
              const frag = detailsNow.fragments.find(item => trustedHlsMediaOrdinal(item.sn) === ordinal);
              const segment: CachedHlsSegment = {
                ...request,
                data,
                mediaStartSeconds: frag?.start ?? ordinal,
                mediaDurationSeconds: frag?.duration && frag.duration > 0 ? frag.duration : 1,
                cachedAtMs: Date.now(),
                mediaOrdinal: ordinal,
                acquiredVia: 'peer',
              };
              hlsSegmentStore.put(segment);
              void transport.publishSegment?.(segment);
            }));
          })().catch(() => {}).finally(() => { if (prefetch === job) prefetch = null; });
        };
        const prefetchExactNextFragment = (
          loadingFrag: {
            sn: number | 'initSegment';
            type?: string;
            level: number;
            start: number;
            duration: number;
          } | undefined,
          part?: unknown,
        ) => {
          if (
            !preparedPlayback
            || cancelled
            || hlsRef.current !== hls
            || !loadingFrag
            || !hlsSegmentStore
            || !hlsPeerTransport
            || !activePeerMode
            || nextFragPrefetch
            || video.seeking
            || !urlHasOpenedRef.current
          ) return;
          const details = hls.levels[loadingFrag.level]?.details;
          if (!details || details.live) return;
          const loadingSn = trustedHlsMediaOrdinal(loadingFrag.sn);
          if (loadingSn == null) return;
          const next = selectExactNextMediaFragment(
            details.fragments,
            loadingSn,
            video.currentTime,
            forwardBufferSeconds,
          );
          const ownership = next
            ? hlsPeerTransport.cooperativeOrigin?.(next.sn, next.url) ?? null
            : null;
          if (!isPreparedLoadingSuccessorPrefetchEligible({
            enabled: isPreparedNextFragmentPrefetchEnabled(),
            loadingType: loadingFrag.type,
            loadingSn: loadingFrag.sn,
            hasPart: part != null,
            next,
            cooperativeOrigin: ownership,
          })) return;
          if (!next || (activePeerMode === 'peer' && !canLoadOrigin(next.url))) return;
          const request = createHlsSegmentRequest({
            url: next.url,
            rangeStart: next.rangeStart,
            rangeEnd: next.rangeEnd,
          });
          if (hlsSegmentStore.hasFragmentOrOriginJob(request.key)) return;
          const job = new AbortController();
          nextFragPrefetch = job;
          const transport = hlsPeerTransport;
          void hlsSegmentStore.acquirePeer(request.key, job.signal, jobSignal => (
            fetchPreparedSuccessorPrefetchPeer(transport, request, next.sn, jobSignal, {
              shouldEscalateAfterCacheMiss: () => {
                if (
                  job.signal.aborted
                  || cancelled
                  || hlsRef.current !== hls
                  || video.seeking
                ) return false;
                const liveOwnership = transport.cooperativeOrigin?.(next.sn, next.url) ?? null;
                return shouldEscalatePreparedSuccessorPrefetchToRemoteOwnerFill({
                  reserve: samplePreparedSuccessorReserve(),
                  cooperativeOrigin: liveOwnership,
                });
              },
            })
          )).then(data => {
            if (job.signal.aborted || cancelled || hlsRef.current !== hls || !data?.byteLength) return;
            if (hlsSegmentStore.get(request.key)) return;
            const segment: CachedHlsSegment = {
              ...request,
              data,
              mediaStartSeconds: next.start,
              mediaDurationSeconds: next.duration,
              cachedAtMs: Date.now(),
              mediaOrdinal: next.sn,
              acquiredVia: 'peer',
            };
            hlsSegmentStore.put(segment);
            void transport.publishSegment?.(segment);
          }).catch(() => {}).finally(() => { if (nextFragPrefetch === job) nextFragPrefetch = null; });
        };
        video.addEventListener('seeking', cancelPrefetch);
        const pausedWarmTimer = window.setInterval(() => {
          if (video.paused && !video.seeking) {
            warmFragments(hls.levels[hls.loadLevel]?.details ?? hls.latestLevelDetails ?? undefined);
            if (hlsPeerTransport?.wantsPreparedRecipeVerification?.()) verifyCooperativeRecipes(hls.loadLevel);
          }
        }, 2500);
        const tipAdmissionTickMs = Math.min(1_000, FIXED_SEED_CONTIGUOUS_TIP_ADMISSION_BUDGET_MS);
        /**
         * Admit the exact earliest contiguous tip hole. The 1s timer remains the
         * recovery path; mutual block-v1:6 may chain the next tip after a
         * successful single-in-flight completion (no speculative overlap) when
         * {@link shouldChainPreparedContiguousTipRefill} allows — peer
         * completions always; local CDN only while tip reserve still needs
         * refill and no remote demand / queued movie outbound is waiting.
         * Stops when the 45s target is reached or the tip SN does not advance.
         */
        const admitContiguousTipHole = (opts?: { requireAdvancePastSn?: number }): void => {
          if (cancelled || hlsRef.current !== hls || !hlsSegmentStore) return;
          // Fixed-seed shared prefetch OR mutual prepared bare/block — not classic sole-seed.
          const tipAdmissionArmed = shouldArmPreparedContiguousTipAdmission({
            fixedSeedSharedPrefetch: hlsSegmentStore.isFixedSeedSharedPrefetch(),
            mutualPreparedSplitReady: hlsPeerTransport?.isMutualPreparedSplitReady?.() === true,
          });
          if (!tipAdmissionArmed) return;
          if (video.seeking || !urlHasOpenedRef.current || tipAdmissionInFlight) return;
          const bufferedThrough = sampleContiguousBufferedThrough();
          if (bufferedThrough == null) return;
          const playheadSeconds = video.currentTime;
          if (!isFixedSeedContiguousTipAdmissionUrgent({ playheadSeconds, bufferedThroughSeconds: bufferedThrough })) {
            return;
          }
          const details = hls.levels[hls.loadLevel]?.details ?? hls.latestLevelDetails ?? undefined;
          if (!details || details.live || !activePeerMode) return;
          const tip = selectFixedSeedContiguousTipAdmissionFragment(details.fragments, {
            playheadSeconds,
            bufferedThroughSeconds: bufferedThrough,
            isPresent: fragment => {
              const ownership = hlsPeerTransport?.cooperativeOrigin?.(fragment.sn, fragment.url) ?? null;
              const request = createHlsSegmentRequest({
                url: fragment.url,
                rangeStart: fragment.rangeStart,
                rangeEnd: fragment.rangeEnd,
              });
              return isFixedSeedSharedPrefetchFragmentHandled({
                ownership,
                canLoadOrigin: activePeerMode !== 'peer' || canLoadOrigin(fragment.url),
                alreadyQueued: Boolean(hlsSegmentStore.get(request.key)),
              });
            },
          });
          if (!tip) return;
          // Completion-driven refill must observe a strictly later tip SN; otherwise
          // fall back to the existing 1s tick instead of spinning the same hole.
          if (
            opts?.requireAdvancePastSn != null
            && !(tip.sn > opts.requireAdvancePastSn)
          ) {
            return;
          }
          const ownership = hlsPeerTransport?.cooperativeOrigin?.(tip.sn, tip.url) ?? null;
          // Paused stays eligible; reconnect/roster churn (ownership null) skips the tick.
          if (!shouldAdmitPreparedContiguousTipHole({
            tipAdmissionArmed: true,
            seeking: video.seeking,
            urlOpened: urlHasOpenedRef.current,
            tipAdmissionInFlight: Boolean(tipAdmissionInFlight),
            ownership,
            paused: video.paused,
          })) return;
          const request = createHlsSegmentRequest({
            url: tip.url,
            rangeStart: tip.rangeStart,
            rangeEnd: tip.rangeEnd,
          });
          if (hlsSegmentStore.get(request.key)) return;
          // Mutual block-v1:6 and fixed-seed shared prefetch may drop the
          // post-success 1s gap (remote always; local only while tip-urgent and
          // mesh egress idle). Bare / block-12 stay timer-paced. Local CDN
          // completions still yield to admitted remote demand / queued movie
          // outbound so eager refill cannot suppress uplink+CDN under
          // half-duplex caps.
          const releaseTipJob = (
            job: AbortController,
            succeeded: boolean,
            completedOwnership: 'local' | 'remote',
          ) => {
            if (tipAdmissionInFlight === job) tipAdmissionInFlight = null;
            const mutualBlock6Ready = hlsPeerTransport?.isMutualPreparedSplitReady?.() === true
              && hlsPeerTransport?.mutualPreparedBlockSize?.() === 6;
            const bufferedThroughNow = sampleContiguousBufferedThrough();
            const reserve = bufferedThroughNow != null
              ? { playheadSeconds: video.currentTime, bufferedThroughSeconds: bufferedThroughNow }
              : null;
            if (
              !succeeded
              || !shouldChainPreparedContiguousTipRefill({
                mutualBlock6Ready,
                fixedSeedSharedPrefetch: hlsSegmentStore.isFixedSeedSharedPrefetch(),
                completedOwnership,
                reserve,
                pendingRemoteDemand: hlsSegmentStore.hasPendingAdmittedOwnerFill(),
                movieOutboundCongested: hlsPeerTransport?.isMovieOutboundCongested?.() === true,
              })
              || job.signal.aborted
              || cancelled
              || hlsRef.current !== hls
              || video.seeking
            ) {
              return;
            }
            admitContiguousTipHole({ requireAdvancePastSn: tip.sn });
          };
          if (ownership === 'local') {
            if (activePeerMode === 'peer' && !canLoadOrigin(tip.url)) return;
            const job = new AbortController();
            tipAdmissionInFlight = job;
            let succeeded = false;
            // Tip reuses the tip-admission budget so dual-full sole-seed CDN can
            // waitlist behind peer/warm flights instead of bouncing null.
            void Promise.resolve(hlsSegmentStore.provide(
              request.key,
              fixedSeedLocalOriginDemandProvideOptions({ signal: job.signal, kind: 'tip' }),
            )).then((data) => {
              succeeded = Boolean(data);
            }).catch(() => {}).finally(() => {
              releaseTipJob(job, succeeded, 'local');
            });
            return;
          }
          if (ownership !== 'remote' || !hlsPeerTransport?.requestCooperativeSegment) return;
          const transport = hlsPeerTransport;
          const job = new AbortController();
          tipAdmissionInFlight = job;
          let succeeded = false;
          void hlsSegmentStore.acquirePeer(
            request.key,
            job.signal,
            jobSignal => fetchFixedSeedSharedRemoteOwnerPrefetch(transport, request, tip.sn, jobSignal),
          ).then(data => {
            if (job.signal.aborted || cancelled || hlsRef.current !== hls || !data?.byteLength) return;
            if (hlsSegmentStore.get(request.key)) return;
            const segment: CachedHlsSegment = {
              ...request,
              data,
              mediaStartSeconds: tip.start,
              mediaDurationSeconds: tip.duration > 0 ? tip.duration : 1,
              cachedAtMs: Date.now(),
              mediaOrdinal: tip.sn,
              acquiredVia: 'peer',
            };
            hlsSegmentStore.put(segment);
            void transport.publishSegment?.(segment);
            succeeded = true;
          }).catch(() => {}).finally(() => {
            releaseTipJob(job, succeeded, 'remote');
          });
        };
        const tipAdmissionTimer = window.setInterval(() => {
          admitContiguousTipHole();
        }, tipAdmissionTickMs);
        const verificationAbort = new AbortController();
        let verifyingPlaylists = false;
        let nextVerificationAt = 0;
        const verifyCooperativeRecipes = (level: number) => {
          const preparedVerify = hlsPeerTransport?.wantsPreparedRecipeVerification?.() === true;
          if (!hlsSegmentStore || verifyingPlaylists || performance.now() < nextVerificationAt) return;
          if (!preparedVerify) {
            if (activePeerMode !== 'peer' || hlsPeerTransport?.cooperativeOrigin?.(0) !== 'local') return;
          } else if (!activePeerMode) {
            return;
          }
          const item = hls.levels[level];
          const details = item?.details;
          if (!details || details.live) return;
          verifyingPlaylists = true;
          nextVerificationAt = performance.now() + 5_000;
          const signal = AbortSignal.any([verificationAbort.signal, AbortSignal.timeout(4_000)]);
          void (async () => {
            await hlsSegmentStore.verifyOriginPlaylist(sourceMediaUrl, signal);
            const variant = item.uri;
            if (variant && variant !== sourceMediaUrl) {
              await hlsSegmentStore.verifyOriginPlaylist(variant, signal);
            }
            registerFragments(details.fragments);
            if (preparedVerify) hlsPeerTransport?.notifyPreparedRecipesReady?.();
          })().catch(() => {}).finally(() => { verifyingPlaylists = false; });
        };
        hls.on(HlsCtor.Events.DESTROYING, () => {
          window.clearInterval(pausedWarmTimer);
          window.clearInterval(tipAdmissionTimer);
          verificationAbort.abort();
          video.removeEventListener('seeking', cancelPrefetch);
          cancelPrefetch();
        });
        hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
          logUrlPlaybackDebug('hls:manifest-parsed');
          const availableLevels = hls.levels;
          const nextQualityOptions: QualityOption[] = availableLevels.map((level, index) => ({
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
        hls.on(HlsCtor.Events.LEVEL_LOADED, (_event, data) => {
          registerFragments(data.details.fragments);
          warmFragments(data.details);
          verifyCooperativeRecipes(data.level);
        });
        hls.on(HlsCtor.Events.FRAG_LOADING, (_event, data) => {
          logUrlPlaybackDebug('hls:frag-loading');
          prefetchExactNextFragment(data.frag, data.part);
          if (!urlHasOpenedRef.current) {
            setUrlLoaderVisibility(true, 'Preparing video...');
            return;
          }
          maybeShowUrlBufferingLoader('Buffering video...');
        });
        hls.on(HlsCtor.Events.FRAG_BUFFERED, () => {
          logUrlPlaybackDebug('hls:frag-buffered');
          warmFragments(hls.levels[hls.loadLevel]?.details ?? hls.latestLevelDetails ?? undefined);
          if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current && video.paused) {
            void tryAutoplayUrlVideo(video);
          }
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

    const loadWithDash = async () => {
      cleanupHlsPlayer();
      clearPlaybackVariantOptions();
      usingNativeAudioTracksRef.current = false;
      setUrlLoaderVisibility(true, 'Preparing video...');

      const DashModule = await import('dashjs').catch(() => null);
      if (cancelled || !DashModule) {
        if (!cancelled) setErrorText('Unable to load the DASH player');
        return;
      }
      if (!DashModule.supportsMediaSource()) {
        setErrorText('MPEG-DASH is not supported by this browser');
        return;
      }

      video.removeAttribute('src');
      video.load();
      const dash = DashModule.MediaPlayer().create() as MediaPlayerClass;
      dashRef.current = dash;
      dash.updateSettings({
        streaming: {
          abr: {
            autoSwitchBitrate: { audio: true, video: true },
            limitBitrateByPortal: true,
            usePixelRatioInLimitBitrateByPortal: true,
          },
        },
      });

      dash.on(DashModule.MediaPlayer.events.STREAM_INITIALIZED, () => {
        if (cancelled || dashRef.current !== dash) return;
        const representations = dash.getRepresentationsByType('video')
          .slice()
          .sort((left, right) => left.bitrateInKbit - right.bitrateInKbit);
        dashRepresentationsRef.current = representations;
        setQualityOptions(representations.map((representation, index) => ({
          level: index,
          label: formatQualityLabel(
            representation.height,
            representation.bandwidth || representation.bitrateInKbit * 1000,
            `Level ${index + 1}`,
          ),
        })));
        setSelectedQualityLevel(-1);

        const tracks = dash.getTracksFor('audio');
        dashAudioTracksRef.current = tracks;
        setAudioTrackOptions(tracks.map((track, index) => ({
          index,
          label: track.labels?.[0]?.text || track.lang || `Track ${index + 1}`,
        })));
        const currentTrack = dash.getCurrentTrackFor('audio');
        setSelectedAudioTrackIndex(Math.max(0, tracks.findIndex((track) => track.id === currentTrack?.id)));
        applyPlaybackToUrlVideo(playbackPositionMsRef.current, isPlaybackPausedRef.current);
        if (pendingUrlAutoplayRef.current && !isPlaybackPausedRef.current) {
          void tryAutoplayUrlVideo(video);
        }
      });
      dash.on(DashModule.MediaPlayer.events.QUALITY_CHANGE_RENDERED, (event) => {
        if (event.mediaType !== 'video') return;
        const index = dashRepresentationsRef.current.findIndex(
          (representation) => representation.id === event.newRepresentation.id,
        );
        if (index >= 0 && !dashAutoQualityRef.current) {
          setSelectedQualityLevel(index);
        }
      });
      dash.on(DashModule.MediaPlayer.events.TRACK_CHANGE_RENDERED, (event) => {
        if (event.mediaType !== 'audio') return;
        const index = dashAudioTracksRef.current.findIndex((track) => track.id === event.newMediaInfo.id);
        if (index >= 0) setSelectedAudioTrackIndex(index);
      });
      dash.on(DashModule.MediaPlayer.events.BUFFER_EMPTY, (event) => {
        if (event.mediaType === 'video') maybeShowUrlBufferingLoader('Buffering video...');
      });
      dash.on(DashModule.MediaPlayer.events.ERROR, (event) => {
        const detail = 'error' in event ? String(event.error) : 'playback';
        setErrorText(`DASH error: ${detail}`);
      });
      dash.initialize(video, sourceMediaUrl, false);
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
      applyPlaybackToUrlVideo(playbackPositionMsRef.current, isPlaybackPausedRef.current);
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
      if (useCorsMedia && !corsDisabledSourcesRef.current.has(sourceMediaUrl)) {
        // Prefer an origin-clean media element so room screenshots can be
        // published. If an arbitrary direct URL does not support CORS, retry
        // once without CORS rather than sacrificing playback.
        corsDisabledSourcesRef.current.add(sourceMediaUrl);
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.removeAttribute('crossorigin');
        video.src = sourceMediaUrl;
        video.load();
        logUrlPlaybackDebug('native:cors-fallback');
        return;
      }
      void loadWithHlsFallback('native-error');
    };

    cleanupHlsPlayer();
    setActiveHlsTransport(null);
    clearPlaybackVariantOptions();
    usingNativeAudioTracksRef.current = false;
    if (isDashSource) {
      void loadWithDash();
      return () => {
        cancelled = true;
        cleanupHlsPlayer();
        clearPlaybackVariantOptions();
      };
    }
    if (peerModeForSession && hlsPeerTransport) {
      video.removeAttribute('src');
      video.load();
      void loadWithHlsFallback(`p2p-${peerModeForSession}`);
      return () => {
        cancelled = true;
        cleanupHlsPlayer();
        clearPlaybackVariantOptions();
      };
    }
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
  }, [
    clearPlaybackVariantOptions,
    cleanupHlsPlayer,
    applyPlaybackToUrlVideo,
    isPlaybackPausedRef,
    // Prepared sessions latch peer mode; key stays stable. Non-prepared remounts on live mode.
    peerModeEffectKey,
    hlsPeerTransport,
    hlsSegmentStore,
    preparedPlaybackUrl,
    roomId,
    roomIdRef,
    sourceMediaUrlRef,
    logUrlPlaybackDebug,
    maybeShowUrlBufferingLoader,
    pendingUrlAutoplayRef,
    setErrorText,
    setUrlLoaderVisibility,
    sourceMediaUrl,
    transportEpoch,
    sourceType,
    playerMounted,
    playbackPositionMsRef,
    tryAutoplayUrlVideo,
    urlHasOpenedRef,
    urlVideoRef,
  ]);

  useEffect(() => {
    if (!roomId || sourceType !== 'url' || !sourceMediaUrl) return;
    applyPlaybackToUrlVideo(playbackPositionMs, isPlaybackPaused);
  }, [applyPlaybackToUrlVideo, isPlaybackPaused, playbackPositionMs, playerMounted, roomId, sourceMediaUrl, transportEpoch, sourceType]);

  return {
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
  };
};
