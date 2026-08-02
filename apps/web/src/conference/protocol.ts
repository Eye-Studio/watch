import type { SignalData } from '../types/watch';
import type { MediaKind, VideoQuality } from './model';

export type ConferenceSignal = SignalData
  | { type: 'media-preferences'; video: VideoQuality; audio: boolean }
  | { type: 'media-preferences-ack'; video: VideoQuality; audio: boolean }
  | { type: 'media-state'; camera: boolean }
  | { type: 'media-receipt'; kind: MediaKind; receiving: boolean }
  | { type: 'renegotiation-request' };

export type ConferenceSignalPayload = { from: string; data: ConferenceSignal };

export const describeConferenceSignal = (data: ConferenceSignal) => {
  if (data.type === 'media-preferences') return { type: data.type, audio: data.audio, video: data.video };
  if (data.type === 'media-preferences-ack') return { type: data.type, audio: data.audio, video: data.video };
  if (data.type === 'media-state') return { type: data.type, camera: data.camera };
  if (data.type === 'media-receipt') return { type: data.type, kind: data.kind, receiving: data.receiving };
  return { type: data.type };
};
