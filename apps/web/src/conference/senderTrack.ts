import type { MediaKind } from './model';

export interface ConferenceSenderLane {
  pc: RTCPeerConnection;
  transceiver: RTCRtpTransceiver;
}

const mediaSections = (sdp: string) => sdp.split(/(?=^m=)/m).filter((section) => section.startsWith('m='));

export const remoteReceivingTransceiver = (pc: RTCPeerConnection, kind: MediaKind) => {
  const sdp = pc.remoteDescription?.sdp;
  if (!sdp) return null;
  const acceptingMids = new Set(mediaSections(sdp)
    .filter((section) => section.startsWith(`m=${kind} `))
    .filter((section) => /(?:^|\r?\n)a=(?:recvonly|sendrecv)(?:\r?\n|$)/m.test(section))
    .map((section) => section.match(/(?:^|\r?\n)a=mid:([^\r\n]+)/m)?.[1])
    .filter((mid): mid is string => Boolean(mid)));
  if (!acceptingMids.size) return null;
  return pc.getTransceivers().find((transceiver) => transceiver.mid != null && acceptingMids.has(transceiver.mid) && transceiver.receiver.track.kind === kind) ?? null;
};

export const addCanonicalConferenceTransceivers = ({
  pc,
  stream,
  videoTrack,
  audioTrack,
}: {
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
}) => {
  const video = pc.addTransceiver(videoTrack ?? 'video', {
    direction: 'sendrecv',
    streams: videoTrack && stream ? [stream] : [],
  });
  const audio = pc.addTransceiver(audioTrack ?? 'audio', {
    direction: 'sendrecv',
    streams: audioTrack && stream ? [stream] : [],
  });
  return { video, audio };
};

export const isReplaceTrackRenegotiationError = (error: unknown) =>
  typeof DOMException !== 'undefined' && error instanceof DOMException
    ? error.name === 'InvalidModificationError'
    : Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'InvalidModificationError');

export const replaceTrackWithPeerRebuildFallback = async ({
  lane,
  kind,
  track,
}: {
  lane: ConferenceSenderLane;
  kind: MediaKind;
  track: MediaStreamTrack | null;
}): Promise<{ peerRebuildRequired: boolean }> => {
  if (track && track.kind !== kind) throw new TypeError(`Expected a ${kind} track, received ${track.kind}`);
  try {
    await lane.transceiver.sender.replaceTrack(track);
    return { peerRebuildRequired: false };
  } catch (error) {
    if (!track || !isReplaceTrackRenegotiationError(error) || lane.pc.signalingState === 'closed') throw error;

    // A third send-only m-line looks tempting here, but native WebRTC stacks may
    // reorder that answer or keep rendering the original receive lane. Rebuild a
    // canonical video -> audio peer instead; its video transceiver is seeded with
    // the local track before the next offer is created.
    return { peerRebuildRequired: true };
  }
};

export const desiredSenderDirection = () => 'sendrecv' as const;
