import { useEffect, useRef } from 'react';

interface FullscreenStreamVideoProps {
  stream: MediaStream;
  muted: boolean;
  volume: number;
  brightness: number;
  contrast: number;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  onClick?: () => void;
}

export const FullscreenStreamVideo: React.FC<FullscreenStreamVideoProps> = ({
  stream,
  muted,
  volume,
  brightness,
  contrast,
  videoRef,
  onClick,
}) => {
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
      disablePictureInPicture
      disableRemotePlayback
      onClick={onClick}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        background: '#000',
        filter: `brightness(${brightness}) contrast(${contrast})`,
        cursor: 'pointer',
      }}
    />
  );
};
