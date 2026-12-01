import { afterEach, describe, expect, it, vi } from 'vitest';
import { negotiationOwner } from '../src/conference/model';
import {
  SEGMENT_DC_CLOSED_RECOVERY_MS,
  SEGMENT_DC_STALL_MS,
  segmentDcChannelIsHealthy,
  segmentDcStallHasDirectIce,
  shouldArmSegmentDcClosedRecovery,
  shouldArmSegmentDcStallRecovery,
  shouldFireSegmentDcClosedRecovery,
  shouldFireSegmentDcStallRecovery,
  shouldGrantFreshSegmentDcAttempt,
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

  it('ignores healthy open+hello channels and non-owner / stale generations', () => {
    expect(segmentDcChannelIsHealthy({ channelReadyState: 'open', helloCompatible: true })).toBe(true);
    expect(shouldArmSegmentDcStallRecovery({
      ...stalled,
      channelReadyState: 'open',
      helloCompatible: true,
    })).toBe(false);
    // Open without hello is still stalled (handshake incomplete).
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, channelReadyState: 'open' })).toBe(true);
    // Hello while still connecting is not healthy either.
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, helloCompatible: true, channelReadyState: 'connecting' })).toBe(true);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, isNegotiationOwner: false })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, currentGeneration: false })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({ ...stalled, connectionState: 'connecting' })).toBe(false);
  });

  it('arms when a mapped channel is closed with a stale hello', () => {
    expect(segmentDcChannelIsHealthy({ channelReadyState: 'closed', helloCompatible: true })).toBe(false);
    expect(shouldArmSegmentDcStallRecovery({
      ...stalled,
      channelReadyState: 'closed',
      helloCompatible: true,
    })).toBe(true);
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

  it('arms closed recovery when hadOpened + closed/mapped with stale hello', () => {
    expect(shouldArmSegmentDcClosedRecovery({
      ...closed,
      channelReadyState: 'closed',
      helloCompatible: true,
    })).toBe(true);
    expect(shouldFireSegmentDcClosedRecovery({
      ...closed,
      channelReadyState: 'closed',
      helloCompatible: true,
    }, SEGMENT_DC_CLOSED_RECOVERY_MS)).toBe(true);
  });

  it('never treats relay ICE as an open→closed recovery case', () => {
    expect(shouldArmSegmentDcClosedRecovery({
      ...closed,
      localIceType: 'relay',
      remoteIceType: 'host',
    })).toBe(false);
  });

  it('grants only one fresh attempt after verified recovered open+hello', () => {
    expect(shouldGrantFreshSegmentDcAttempt({
      attempted: true,
      freshAlreadyGranted: false,
      channelReadyState: 'open',
      helloCompatible: true,
    })).toBe(true);
    expect(shouldGrantFreshSegmentDcAttempt({
      attempted: true,
      freshAlreadyGranted: true,
      channelReadyState: 'open',
      helloCompatible: true,
    })).toBe(false);
    expect(shouldGrantFreshSegmentDcAttempt({
      attempted: true,
      freshAlreadyGranted: false,
      channelReadyState: 'closed',
      helloCompatible: true,
    })).toBe(false);
  });
});

describe('segment DC closed recovery fake-clock behavior', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires forced-close recovery once and ignores late duplicate refreshes', () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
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
    let attempted = false;
    let armedAt: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fires: number[] = [];

    const cancel = () => {
      if (timer != null) clearTimeout(timer);
      timer = null;
      armedAt = null;
    };
    const refresh = (snapshot: SegmentDcClosedRecoverySnapshot = closed) => {
      if (attempted) {
        cancel();
        return;
      }
      if (!shouldArmSegmentDcClosedRecovery({ ...snapshot, alreadyAttempted: attempted })) {
        // Mirror production: hint-less null-ICE must not cancel an armed closed timer.
        if (timer != null && !segmentDcStallHasDirectIce(snapshot)) return;
        cancel();
        return;
      }
      if (timer != null) return;
      armedAt = performance.now();
      timer = setTimeout(() => {
        timer = null;
        const started = armedAt;
        armedAt = null;
        if (started == null || attempted) return;
        const elapsed = performance.now() - started;
        if (!shouldFireSegmentDcClosedRecovery({ ...snapshot, alreadyAttempted: attempted }, elapsed)) return;
        attempted = true;
        fires.push(performance.now());
      }, SEGMENT_DC_CLOSED_RECOVERY_MS);
    };

    refresh();
    // Hint-less mid-wait refresh must keep the single armed timer.
    refresh({ ...closed, localIceType: null, remoteIceType: null });
    now = SEGMENT_DC_CLOSED_RECOVERY_MS - 1;
    vi.advanceTimersByTime(SEGMENT_DC_CLOSED_RECOVERY_MS - 1);
    expect(fires).toEqual([]);
    now = SEGMENT_DC_CLOSED_RECOVERY_MS;
    vi.advanceTimersByTime(1);
    expect(fires).toHaveLength(1);

    // Late duplicate close/refresh after the attempt must not fire again.
    refresh();
    refresh({ ...closed, channelReadyState: 'closed', helloCompatible: true });
    now += SEGMENT_DC_CLOSED_RECOVERY_MS * 3;
    vi.advanceTimersByTime(SEGMENT_DC_CLOSED_RECOVERY_MS * 3);
    expect(fires).toHaveLength(1);
  });
});
