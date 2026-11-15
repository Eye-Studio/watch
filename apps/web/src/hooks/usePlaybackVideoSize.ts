import { useEffect, useState } from 'react';
import type { RefObject } from 'react';

/** Decoder dimensions, not the CSS player size or the source's advertised maximum. */
export const usePlaybackVideoSize = (
  videoRef: RefObject<HTMLVideoElement | null>, sourceKey: string | null,
  stream: MediaStream | null,
) => {
  const [size, setSize] = useState<{ key: string; label: string } | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    setSize(null);
    if (!video || !sourceKey) return;
    const update = () => {
      const label = video.readyState >= HTMLMediaElement.HAVE_METADATA && video.videoWidth > 0 && video.videoHeight > 0
        ? `${video.videoWidth}×${video.videoHeight}` : '';
      setSize((old) => old?.key === sourceKey && old.label === label ? old : { key: sourceKey, label });
    };
    update();
    video.addEventListener('resize', update);
    video.addEventListener('loadedmetadata', update);
    video.addEventListener('emptied', update);
    return () => {
      video.removeEventListener('resize', update);
      video.removeEventListener('loadedmetadata', update);
      video.removeEventListener('emptied', update);
    };
  }, [videoRef, sourceKey, stream]);
  return size?.key === sourceKey ? size.label : '';
};
