import { describe, expect, test, vi } from 'vitest';
import { desiredSenderDirection, isReplaceTrackRenegotiationError, replaceTrackWithSendLaneFallback, type ConferenceSenderLane } from '../src/conference/senderTrack';

const makeLane = (replaceTrack: (track: MediaStreamTrack | null) => Promise<void>, dedicatedSend = false) => {
  const transceiver = {
    direction: dedicatedSend ? 'sendonly' : 'sendrecv',
    sender: { replaceTrack },
  } as unknown as RTCRtpTransceiver;
  const addTransceiver = vi.fn(() => ({ direction: 'sendonly', sender: { replaceTrack: vi.fn() } }) as unknown as RTCRtpTransceiver);
  const pc = { signalingState: 'stable', addTransceiver } as unknown as RTCPeerConnection;
  return { pc, lane: { pc, transceiver, dedicatedSend } satisfies ConferenceSenderLane, addTransceiver };
};

describe('conference sender track fallback', () => {
  test('keeps the negotiated lane when replaceTrack succeeds', async () => {
    const replaceTrack = vi.fn(async () => undefined);
    const { pc, lane, addTransceiver } = makeLane(replaceTrack);
    const track = { kind: 'video' } as MediaStreamTrack;

    const result = await replaceTrackWithSendLaneFallback({ pc, lane, kind: 'video', track, stream: null });

    expect(replaceTrack).toHaveBeenCalledWith(track);
    expect(result).toEqual({ lane, fallbackCreated: false });
    expect(addTransceiver).not.toHaveBeenCalled();
    expect(desiredSenderDirection(result.lane)).toBe('sendrecv');
  });

  test('creates one send-only lane when replaceTrack requires renegotiation', async () => {
    const replaceTrack = vi.fn(async () => { throw new DOMException('Renegotiation required', 'InvalidModificationError'); });
    const { pc, lane, addTransceiver } = makeLane(replaceTrack);
    const track = { kind: 'video' } as MediaStreamTrack;
    const stream = {} as MediaStream;

    const result = await replaceTrackWithSendLaneFallback({ pc, lane, kind: 'video', track, stream });

    expect(lane.transceiver.direction).toBe('recvonly');
    expect(addTransceiver).toHaveBeenCalledWith(track, { direction: 'sendonly', streams: [stream] });
    expect(result.fallbackCreated).toBe(true);
    expect(result.lane.dedicatedSend).toBe(true);
    expect(desiredSenderDirection(result.lane)).toBe('sendonly');
  });

  test('retires an incompatible dedicated lane before replacing it', async () => {
    const replaceTrack = vi.fn(async () => { throw { name: 'InvalidModificationError' }; });
    const { pc, lane } = makeLane(replaceTrack, true);
    const result = await replaceTrackWithSendLaneFallback({ pc, lane, kind: 'audio', track: { kind: 'audio' } as MediaStreamTrack, stream: null });

    expect(lane.transceiver.direction).toBe('inactive');
    expect(result.lane.dedicatedSend).toBe(true);
  });

  test('does not add a lane for detach or unrelated failures', async () => {
    const invalidReplace = vi.fn(async () => { throw new DOMException('Renegotiation required', 'InvalidModificationError'); });
    const invalid = makeLane(invalidReplace);
    await expect(replaceTrackWithSendLaneFallback({ pc: invalid.pc, lane: invalid.lane, kind: 'video', track: null, stream: null })).rejects.toMatchObject({ name: 'InvalidModificationError' });
    expect(invalid.addTransceiver).not.toHaveBeenCalled();

    const otherReplace = vi.fn(async () => { throw new DOMException('sender stopped', 'InvalidStateError'); });
    const other = makeLane(otherReplace);
    await expect(replaceTrackWithSendLaneFallback({ pc: other.pc, lane: other.lane, kind: 'video', track: { kind: 'video' } as MediaStreamTrack, stream: null })).rejects.toMatchObject({ name: 'InvalidStateError' });
    expect(other.addTransceiver).not.toHaveBeenCalled();
  });

  test('recognizes browser and cross-realm InvalidModificationError shapes', () => {
    expect(isReplaceTrackRenegotiationError(new DOMException('', 'InvalidModificationError'))).toBe(true);
    expect(isReplaceTrackRenegotiationError({ name: 'InvalidModificationError' })).toBe(true);
    expect(isReplaceTrackRenegotiationError({ name: 'InvalidStateError' })).toBe(false);
  });
});
