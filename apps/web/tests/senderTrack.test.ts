import { describe, expect, test, vi } from 'vitest';
import { addCanonicalConferenceTransceivers, desiredSenderDirection, isReplaceTrackRenegotiationError, replaceTrackWithPeerRebuildFallback, type ConferenceSenderLane } from '../src/conference/senderTrack';

const makeLane = (replaceTrack: (track: MediaStreamTrack | null) => Promise<void>) => {
  const transceiver = {
    direction: 'sendrecv',
    sender: { replaceTrack },
  } as unknown as RTCRtpTransceiver;
  const pc = { signalingState: 'stable' } as unknown as RTCPeerConnection;
  return { pc, lane: { pc, transceiver } satisfies ConferenceSenderLane };
};

describe('conference sender track fallback', () => {
  test('creates canonical video then audio m-lines and seeds available local tracks', () => {
    const added: Array<{ source: string | MediaStreamTrack; init: RTCRtpTransceiverInit }> = [];
    const pc = {
      addTransceiver: vi.fn((source: string | MediaStreamTrack, init: RTCRtpTransceiverInit) => {
        added.push({ source, init });
        return { sender: {}, receiver: {} } as RTCRtpTransceiver;
      }),
    } as unknown as RTCPeerConnection;
    const stream = {} as MediaStream;
    const videoTrack = { kind: 'video' } as MediaStreamTrack;

    addCanonicalConferenceTransceivers({ pc, stream, videoTrack, audioTrack: null });

    expect(added).toEqual([
      { source: videoTrack, init: { direction: 'sendrecv', streams: [stream] } },
      { source: 'audio', init: { direction: 'sendrecv', streams: [] } },
    ]);
  });

  test('keeps the negotiated lane when replaceTrack succeeds', async () => {
    const replaceTrack = vi.fn(async () => undefined);
    const { lane } = makeLane(replaceTrack);
    const track = { kind: 'video' } as MediaStreamTrack;

    const result = await replaceTrackWithPeerRebuildFallback({ lane, kind: 'video', track });

    expect(replaceTrack).toHaveBeenCalledWith(track);
    expect(result).toEqual({ peerRebuildRequired: false });
    expect(desiredSenderDirection()).toBe('sendrecv');
  });

  test('requests a canonical peer rebuild when replaceTrack requires renegotiation', async () => {
    const replaceTrack = vi.fn(async () => { throw new DOMException('Renegotiation required', 'InvalidModificationError'); });
    const { lane } = makeLane(replaceTrack);
    const track = { kind: 'video' } as MediaStreamTrack;
    const result = await replaceTrackWithPeerRebuildFallback({ lane, kind: 'video', track });

    expect(lane.transceiver.direction).toBe('sendrecv');
    expect(result.peerRebuildRequired).toBe(true);
  });

  test('does not add a lane for detach or unrelated failures', async () => {
    const invalidReplace = vi.fn(async () => { throw new DOMException('Renegotiation required', 'InvalidModificationError'); });
    const invalid = makeLane(invalidReplace);
    await expect(replaceTrackWithPeerRebuildFallback({ lane: invalid.lane, kind: 'video', track: null })).rejects.toMatchObject({ name: 'InvalidModificationError' });

    const otherReplace = vi.fn(async () => { throw new DOMException('sender stopped', 'InvalidStateError'); });
    const other = makeLane(otherReplace);
    await expect(replaceTrackWithPeerRebuildFallback({ lane: other.lane, kind: 'video', track: { kind: 'video' } as MediaStreamTrack })).rejects.toMatchObject({ name: 'InvalidStateError' });
  });

  test('recognizes browser and cross-realm InvalidModificationError shapes', () => {
    expect(isReplaceTrackRenegotiationError(new DOMException('', 'InvalidModificationError'))).toBe(true);
    expect(isReplaceTrackRenegotiationError({ name: 'InvalidModificationError' })).toBe(true);
    expect(isReplaceTrackRenegotiationError({ name: 'InvalidStateError' })).toBe(false);
  });
});
