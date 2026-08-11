import { useEffect, useRef, useState } from 'react';

interface FullscreenStreamVideoProps {
  stream: MediaStream;
  muted: boolean;
  volume: number;
  brightness: number;
  contrast: number;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  onClick?: () => void;
  onFrameReady?: () => void;
  pictureInPictureEnabled?: boolean;
}

export const FullscreenStreamVideo: React.FC<FullscreenStreamVideoProps> = ({
  stream,
  muted,
  volume,
  brightness,
  contrast,
  videoRef,
  onClick,
  onFrameReady,
  pictureInPictureEnabled = false,
}) => {
  const fallbackRef = useRef<HTMLVideoElement | null>(null);
  const ref = videoRef ?? fallbackRef;
  const [frameVisible, setFrameVisible] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;

    video.muted = muted;
    video.volume = Math.max(0, Math.min(1, volume));
    video.srcObject = stream;
    setFrameVisible(false);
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
      disablePictureInPicture={!pictureInPictureEnabled}
      disableRemotePlayback
      onClick={onClick}
      onLoadedData={() => { setFrameVisible(true); onFrameReady?.(); }}
      onPlaying={() => { setFrameVisible(true); onFrameReady?.(); }}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        background: '#000',
        filter: `brightness(${brightness}) contrast(${contrast})`,
        cursor: 'pointer',
        opacity: frameVisible ? 1 : 0,
        transition: 'opacity 320ms ease',
      }}
    />
  );
};
