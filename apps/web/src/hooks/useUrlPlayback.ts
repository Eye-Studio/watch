import { useCallback, useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import type { MediaInfo, MediaPlayerClass, Representation } from 'dashjs';
import type { AudioTrackOption, QualityOption, SourceType } from '../types/watch';
import { formatQualityLabel } from '../utils/watch';
import {
  createPeerHlsFragmentLoader,
  HlsSegmentStore,
  type HlsPeerMode,
  type HlsPeerTransport,
} from '../media/p2pHls';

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
  playbackPositionMs,
  isPlaybackPaused,
  isSafariClient,
  playerMounted,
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
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([]);
  const [selectedQualityLevel, setSelectedQualityLevel] = useState(-1);
  const [audioTrackOptions, setAudioTrackOptions] = useState<AudioTrackOption[]>([]);
  const [selectedAudioTrackIndex, setSelectedAudioTrackIndex] = useState(0);
  const transportEpoch = `${roomId ?? ''}\u0000${sourceType ?? ''}\u0000${sourceMediaUrl ?? ''}`;
  const [transportSample, setTransportSample] = useState<{ epoch: string; value: 'origin' | 'peer' | null } | null>(null);
  // Old loaders can finish during a source switch. Never carry their last P2P
  // observation into another movie, even before the new loader's effect runs.
  const setActiveHlsTransport = useCallback((value: 'origin' | 'peer' | null) => {
    setTransportSample({ epoch: transportEpoch, value });
  }, [transportEpoch]);
  const activeHlsTransport = transportSample?.epoch === transportEpoch ? transportSample.value : null;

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
  }, [tryAutoplayUrlVideo, urlVideoRef]);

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
        const peerFragmentLoader = hlsPeerMode && hlsPeerTransport
          ? createPeerHlsFragmentLoader({
            mode: hlsPeerMode,
            transport: hlsPeerTransport,
            store: hlsSegmentStore ?? new HlsSegmentStore({ retentionSeconds: 30 }),
            originLoader: HlsCtor.DefaultConfig.loader as unknown as Parameters<
              typeof createPeerHlsFragmentLoader
            >[0]['originLoader'],
            onTransportChange: setActiveHlsTransport,
          })
          : undefined;
        const hls = new HlsCtor({
          capLevelToPlayerSize: !hlsPeerMode,
          enableWorker: true,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          startPosition: Math.max(0, playbackPositionMsRef.current / 1_000),
          ...(hlsPeerMode ? { startLevel: 0 } : {}),
          ...(peerFragmentLoader ? { fLoader: peerFragmentLoader } : {}),
        });
        if (hlsPeerMode) hls.autoLevelCapping = 0;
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
          const availableLevels = hlsPeerMode ? hls.levels.slice(0, 1) : hls.levels;
          const nextQualityOptions: QualityOption[] = availableLevels.map((level, index) => ({
            level: index,
            label: formatQualityLabel(level.height, level.bitrate, `Level ${index + 1}`),
          }));
          setQualityOptions(nextQualityOptions);
          setSelectedQualityLevel(hlsPeerMode ? 0 : hls.currentLevel);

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
    if (hlsPeerMode && hlsPeerTransport) {
      video.removeAttribute('src');
      video.load();
      void loadWithHlsFallback(`p2p-${hlsPeerMode}`);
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
    hlsPeerMode,
    hlsPeerTransport,
    hlsSegmentStore,
    logUrlPlaybackDebug,
    maybeShowUrlBufferingLoader,
    pendingUrlAutoplayRef,
    setErrorText,
    setUrlLoaderVisibility,
    sourceMediaUrl,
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
  }, [applyPlaybackToUrlVideo, isPlaybackPaused, playbackPositionMs, playerMounted, roomId, sourceMediaUrl, sourceType]);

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
