import type { MediaKind } from './model';

export interface ConferenceSenderLane {
  pc: RTCPeerConnection;
  transceiver: RTCRtpTransceiver;
  dedicatedSend: boolean;
}

export const isReplaceTrackRenegotiationError = (error: unknown) =>
  typeof DOMException !== 'undefined' && error instanceof DOMException
    ? error.name === 'InvalidModificationError'
    : Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'InvalidModificationError');

export const replaceTrackWithSendLaneFallback = async ({
  pc,
  lane,
  kind,
  track,
  stream,
}: {
  pc: RTCPeerConnection;
  lane: ConferenceSenderLane;
  kind: MediaKind;
  track: MediaStreamTrack | null;
  stream: MediaStream | null;
}): Promise<{ lane: ConferenceSenderLane; fallbackCreated: boolean }> => {
  if (track && track.kind !== kind) throw new TypeError(`Expected a ${kind} track, received ${track.kind}`);
  try {
    await lane.transceiver.sender.replaceTrack(track);
    return { lane, fallbackCreated: false };
  } catch (error) {
    if (!track || !isReplaceTrackRenegotiationError(error) || pc.signalingState === 'closed') throw error;

    // Some Chromium/native SDP combinations negotiate a receive-capable m-line
    // whose sender envelope cannot accept a later null -> camera/microphone
    // replacement. Preserve that lane for inbound media and advertise the local
    // source on a fresh send-only m-line in the next offer/answer cycle.
    lane.transceiver.direction = lane.dedicatedSend ? 'inactive' : 'recvonly';
    const replacement = pc.addTransceiver(track, {
      direction: 'sendonly',
      streams: stream ? [stream] : [],
    });
    return {
      lane: { pc, transceiver: replacement, dedicatedSend: true },
      fallbackCreated: true,
    };
  }
};

export const desiredSenderDirection = (lane: ConferenceSenderLane) => lane.dedicatedSend ? 'sendonly' : 'sendrecv';
