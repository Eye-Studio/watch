import { describe, expect, it } from 'vitest';
import { negotiationOwner } from '../src/conference/model';
import {
  SEGMENT_DC_CLOSED_RECOVERY_MS,
  SEGMENT_DC_STALL_MS,
  shouldArmSegmentDcClosedRecovery,
  shouldArmSegmentDcStallRecovery,
  shouldFireSegmentDcClosedRecovery,
  shouldFireSegmentDcStallRecovery,
  type SegmentDcClosedRecoverySnapshot,
  type SegmentDcStallSnapshot,
} from '../src/conference/iceTransport';

describe('negotiationOwner', () => {
  it('selects exactly one owner for mixed-case Socket.IO ids', () => {
    expect(negotiationOwner('AbC-123', 'abc-123')).toBe(true);
    expect(negotiationOwner('abc-123', 'AbC-123')).toBe(false);
  });

  it('uses raw code-unit punctuation ordering shared by Kotlin and Swift', () => {
    expect(negotiationOwner('-peer', '_peer')).toBe(true);
    expect(negotiationOwner('_peer', '-peer')).toBe(false);
    expect(negotiationOwner('0peer', '_peer')).toBe(true);
    expect(negotiationOwner('_peer', '0peer')).toBe(false);
  });

  it('never assigns ownership to equal ids', () => {
    expect(negotiationOwner('same-id', 'same-id')).toBe(false);
  });
});

describe('segment DC stall recovery predicate', () => {
  const stalled: SegmentDcStallSnapshot = {
    connectionState: 'connected',
    currentGeneration: true,
    isNegotiationOwner: true,
    alreadyAttempted: false,
    localIceType: 'prflx',
    remoteIceType: 'prflx',
    channelReadyState: 'connecting',
    helloCompatible: false,
  };

  it('arms when connected + direct ICE + DC stuck connecting for the owner', () => {
    expect(shouldArmSegmentDcStallRecovery(stalled)).toBe(true);
    expect(shouldFireSegmentDcStallRecovery(stalled, SEGMENT_DC_STALL_MS)).toBe(true);
    expect(shouldFireSegmentDcStallRecovery(stalled, SEGMENT_DC_STALL_MS - 1)).toBe(false);
  });

  it('rebuilds at most once across a replacement generation for the peer lifecycle', () => {
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, alreadyAttempted: true })).toBe(false);
    expect(shouldFireSegmentDcStallRecovery({ ...stalled, alreadyAttempted: true }, SEGMENT_DC_STALL_MS)).toBe(false);
  });

  it('ignores open/hello-compatible channels and non-owner / stale generations', () => {
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, channelReadyState: 'open' })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, helloCompatible: true, channelReadyState: 'connecting' })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, isNegotiationOwner: false })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, currentGeneration: false })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, connectionState: 'connecting' })).toBe(false);
  });

  it('never treats relay ICE as a segment-DC stall recovery case', () => {
    expect(shouldArmSegmentDcStallRecovery({
      ...stalled,
      localIceType: 'relay',
      remoteIceType: 'srflx',
    })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({
      ...stalled,
      localIceType: 'host',
      remoteIceType: 'relay',
    })).toBe(false);
  });
});

describe('segment DC closed recovery predicate', () => {
  const closed: SegmentDcClosedRecoverySnapshot = {
    connectionState: 'connected',
    currentGeneration: true,
    isNegotiationOwner: true,
    alreadyAttempted: false,
    localIceType: 'host',
    remoteIceType: 'host',
    channelReadyState: null,
    helloCompatible: false,
    hadOpened: true,
    peerStillInRoom: true,
    intentionalClose: false,
  };

  it('arms when a previously open channel died while both peers remain in-room', () => {
    expect(shouldArmSegmentDcClosedRecovery(closed)).toBe(true);
    expect(shouldFireSegmentDcClosedRecovery(closed, SEGMENT_DC_CLOSED_RECOVERY_MS)).toBe(true);
    expect(shouldFireSegmentDcClosedRecovery(closed, SEGMENT_DC_CLOSED_RECOVERY_MS - 1)).toBe(false);
  });

  it('shares the one-attempt budget and requires a single negotiation owner', () => {
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, alreadyAttempted: true })).toBe(false);
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, isNegotiationOwner: false })).toBe(false);
    expect(shouldFireSegmentDcClosedRecovery({ ...closed, alreadyAttempted: true }, SEGMENT_DC_CLOSED_RECOVERY_MS)).toBe(false);
  });

  it('ignores cleanup, peer leave, healthy open channels, and never-opened peers', () => {
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, intentionalClose: true })).toBe(false);
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, peerStillInRoom: false })).toBe(false);
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, hadOpened: false })).toBe(false);
    expect(shouldArmSegmentDcClosedRecovery({
      ...closed,
      channelReadyState: 'open',
      helloCompatible: true,
    })).toBe(false);
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, currentGeneration: false })).toBe(false);
    expect(shouldArmSegmentDcClosedRecovery({ ...closed, connectionState: 'connecting' })).toBe(false);
  });

  it('never treats relay ICE as an open→closed recovery case', () => {
    expect(shouldArmSegmentDcClosedRecovery({
      ...closed,
      localIceType: 'relay',
      remoteIceType: 'host',
    })).toBe(false);
  });
});
