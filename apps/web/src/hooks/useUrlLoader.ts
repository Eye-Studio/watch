import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

interface UseUrlLoaderOptions {
  showPlayer: boolean;
  sourceType: string | null;
  sourceMediaUrl: string | null;
  isPlaybackPaused: boolean;
  isPlaybackPausedRef: React.RefObject<boolean> | { current: boolean };
  urlVideoRef: React.RefObject<HTMLVideoElement | null>;
  pendingUrlAutoplayRef: React.RefObject<boolean> | { current: boolean };
  setUrlAutoplayOnMount: (value: boolean) => void;
}

export const useUrlLoader = ({
  showPlayer,
  sourceType,
  sourceMediaUrl,
  isPlaybackPaused,
  isPlaybackPausedRef,
  urlVideoRef,
  pendingUrlAutoplayRef,
  setUrlAutoplayOnMount,
}: UseUrlLoaderOptions) => {
  const urlLoaderOverlayRef = useRef<HTMLDivElement | null>(null);
  const urlLoaderLabelRef = useRef<HTMLParagraphElement | null>(null);
  const urlLoaderVisibleRef = useRef(false);
  const urlLoaderLabelTextRef = useRef('Preparing video...');
  const urlLoaderShowTimerRef = useRef<number | null>(null);
  const urlLastProgressAtMsRef = useRef(0);
  const urlHasOpenedRef = useRef(false);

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
      const hasCurrentData = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      const hasRenderedFrame = video.videoWidth > 0 && video.videoHeight > 0;
      const hasDuration = Number.isFinite(video.duration) && video.duration > 0;
      const hasBuffered = video.buffered.length > 0;
      // A joined room may intentionally be paused. In that state currentTime
      // never advances, but loadeddata already proves the poster frame is ready.
      if (!hasCurrentData && !hasRenderedFrame && !hasDuration && !hasBuffered) {
        return;
      }
    }
    urlLastProgressAtMsRef.current = Date.now();
    urlHasOpenedRef.current = true;
    setUrlLoaderVisibility(false);
  }, [setUrlLoaderVisibility, urlVideoRef]);

  const maybeShowUrlBufferingLoader = useCallback((label = 'Buffering video...') => {
    const video = urlVideoRef.current;
    if (!video || sourceType !== 'url') return;
    if (isPlaybackPausedRef.current || video.paused || video.ended) return;
    if (Date.now() - urlLastProgressAtMsRef.current < 700) return;
    setUrlLoaderVisibility(true, label, 180);
  }, [isPlaybackPausedRef, setUrlLoaderVisibility, sourceType, urlVideoRef]);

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
  }, [
    isPlaybackPausedRef,
    pendingUrlAutoplayRef,
    setUrlAutoplayOnMount,
    setUrlLoaderVisibility,
    sourceMediaUrl,
    sourceType,
  ]);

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
    }
  }, [isPlaybackPaused, setUrlLoaderVisibility, sourceType]);

  useEffect(() => () => {
    if (urlLoaderShowTimerRef.current !== null) {
      window.clearTimeout(urlLoaderShowTimerRef.current);
      urlLoaderShowTimerRef.current = null;
    }
  }, []);

  return {
    urlLoaderOverlayRef,
    urlLoaderLabelRef,
    urlLastProgressAtMsRef,
    urlHasOpenedRef,
    urlLoaderShowTimerRef,
    setUrlLoaderVisibility,
    hideUrlLoaderIfPlaybackAlive,
    maybeShowUrlBufferingLoader,
  };
};
