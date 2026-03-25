import { useCallback, useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import type { AudioTrackOption, QualityOption, SourceType } from '../types/watch';
import { formatQualityLabel } from '../utils/watch';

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
}

export const useUrlPlayback = ({
  roomId,
  sourceType,
  sourceMediaUrl,
  playbackPositionMs,
  isPlaybackPaused,
  isSafariClient,
  roomIdRef,
  sourceTypeRef,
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
}: UseUrlPlaybackOptions) => {
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([]);
  const [selectedQualityLevel, setSelectedQualityLevel] = useState(-1);
  const [audioTrackOptions, setAudioTrackOptions] = useState<AudioTrackOption[]>([]);
  const [selectedAudioTrackIndex, setSelectedAudioTrackIndex] = useState(0);

  const hlsRef = useRef<Hls | null>(null);
  const usingNativeAudioTracksRef = useRef(false);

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
  }, [closeAudioMenu, urlVideoRef]);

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
  }, [isPlaybackPausedRef, playbackPositionMsRef, roomIdRef, sourceMediaUrlRef, sourceTypeRef, urlVideoRef]);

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
  }, [
    clearPlaybackVariantOptions,
    cleanupHlsPlayer,
    isPlaybackPausedRef,
    logUrlPlaybackDebug,
    maybeShowUrlBufferingLoader,
    pendingUrlAutoplayRef,
    setErrorText,
    setUrlLoaderVisibility,
    sourceMediaUrl,
    sourceType,
    tryAutoplayUrlVideo,
    urlHasOpenedRef,
    urlVideoRef,
  ]);

  useEffect(() => {
    if (!roomId || sourceType !== 'url' || !sourceMediaUrl) return;
    applyPlaybackToUrlVideo(playbackPositionMs, isPlaybackPaused);
  }, [applyPlaybackToUrlVideo, isPlaybackPaused, playbackPositionMs, roomId, sourceMediaUrl, sourceType]);

  return {
    qualityOptions,
    selectedQualityLevel,
    audioTrackOptions,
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
