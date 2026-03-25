import { useCallback, useRef, useState } from 'react';
import type { SourceType } from '../types/watch';

interface StreamableVideoElement extends HTMLVideoElement {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
}

interface WebkitAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

interface UseLocalMediaPublishingOptions {
  sourceTypeRef: React.RefObject<SourceType | null> | { current: SourceType | null };
  roomIdRef: React.RefObject<string | null> | { current: string | null };
  localStreamRef: React.RefObject<MediaStream | null> | { current: MediaStream | null };
  localVideoRef: React.RefObject<HTMLVideoElement | null>;
  urlVideoRef: React.RefObject<HTMLVideoElement | null>;
  emitSyncState: (paused: boolean, positionMs: number) => void;
  updateRoomSource: (nextSourceType: SourceType, mediaUrl?: string, durationMs?: number) => void;
  waitForVideoMetadata: (video: HTMLVideoElement) => Promise<void>;
  waitForVideoCurrentData: (video: HTMLVideoElement) => Promise<void>;
  tryAutoplayHiddenVideo: (video: HTMLVideoElement) => Promise<void>;
  setErrorText: (value: string | null) => void;
  setSourceMediaUrl: (value: string | null) => void;
  setSourceType: (value: SourceType | null) => void;
  setPlaybackDurationMs: (value: number) => void;
  setPlaybackPositionMs: (value: number) => void;
  setIsPlaybackPaused: (value: boolean) => void;
  setPlaybackAnchorStartedAtMs: (value: number | null) => void;
  setPlaybackAnchorPositionMs: (value: number | null) => void;
  pendingLocalFileStartupSyncRef: React.RefObject<boolean> | { current: boolean };
}

export const useLocalMediaPublishing = ({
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
  setSourceType,
  setPlaybackDurationMs,
  setPlaybackPositionMs,
  setIsPlaybackPaused,
  setPlaybackAnchorStartedAtMs,
  setPlaybackAnchorPositionMs,
  pendingLocalFileStartupSyncRef,
}: UseLocalMediaPublishingOptions) => {
  const localFileUrlRef = useRef<string | null>(null);
  const localFileCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localFileCanvasStreamRef = useRef<MediaStream | null>(null);
  const localFileAudioContextRef = useRef<AudioContext | null>(null);
  const localFileAudioSourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const localFileAudioDestinationNodeRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const localFileDrawRafRef = useRef<number | null>(null);
  const [localPreviewStream, setLocalPreviewStream] = useState<MediaStream | null>(null);

  const logLocalFileDebug = useCallback((step: string, details?: Record<string, unknown>) => {
    const payload = {
      step,
      ua: navigator.userAgent,
      sourceType: sourceTypeRef.current,
      roomId: roomIdRef.current,
      ...details,
    };
    console.info('[local-file-debug]', payload);
  }, [roomIdRef, sourceTypeRef]);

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
    [
      emitSyncState,
      localVideoRef,
      setIsPlaybackPaused,
      setPlaybackAnchorPositionMs,
      setPlaybackAnchorStartedAtMs,
      setPlaybackPositionMs,
    ],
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
  }, [localStreamRef, localVideoRef]);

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

  const publishStream = useCallback(
    (
      stream: MediaStream,
      nextSourceType: SourceType,
      mediaUrl?: string,
      durationMs?: number,
    ) => {
      setSourceMediaUrl(mediaUrl ?? null);
      setPlaybackDurationMs(Math.max(0, durationMs ?? 0));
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
      if (nextSourceType === 'webrtc_file' && roomIdRef.current) {
        window.setTimeout(() => {
          const video = localVideoRef.current;
          if (!video || !roomIdRef.current || sourceTypeRef.current !== 'webrtc_file') return;
          const nextPositionMs = Math.max(0, Math.round(video.currentTime * 1000));
          emitSyncState(video.paused, nextPositionMs);
          pendingLocalFileStartupSyncRef.current = false;
        }, 0);
      }
    },
    [
      emitSyncState,
      localStreamRef,
      localVideoRef,
      pendingLocalFileStartupSyncRef,
      roomIdRef,
      setIsPlaybackPaused,
      setPlaybackAnchorPositionMs,
      setPlaybackAnchorStartedAtMs,
      setPlaybackDurationMs,
      setPlaybackPositionMs,
      setSourceMediaUrl,
      setSourceType,
      sourceTypeRef,
      updateRoomSource,
      urlVideoRef,
    ],
  );

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      publishStream(stream, 'webrtc_camera');
    } catch (error) {
      setErrorText(`Camera start failed: ${String(error)}`);
    }
  }, [publishStream, setErrorText]);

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
      } finally {
        event.target.value = '';
      }
    },
    [
      createFilePlaybackStream,
      logLocalFileDebug,
      localVideoRef,
      publishStream,
      setErrorText,
      setSourceMediaUrl,
      tryAutoplayHiddenVideo,
      waitForVideoCurrentData,
      waitForVideoMetadata,
    ],
  );

  return {
    localPreviewStream,
    logLocalFileDebug,
    applyLocalFileControl,
    stopLocalStream,
    publishStream,
    startCamera,
    onPickVideoFile,
  };
};
