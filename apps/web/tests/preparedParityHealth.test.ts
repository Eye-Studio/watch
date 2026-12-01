import { describe, expect, it } from 'vitest';
import {
  createPreparedParityHealthSnapshot,
  notePreparedParityMutualReady,
  notePreparedParityRemoteReadyCleared,
  resetPreparedParityHealth,
  shouldBlockPreparedClassicSeedFallthrough,
  shouldUsePreparedPostMutualLocalDirect,
} from '../src/media/preparedParityHealth';

describe('fixed-seed post-mutual readiness latch', () => {
  it('starts cold and latches hadMutualReady once', () => {
    const cold = createPreparedParityHealthSnapshot();
    expect(cold.hadMutualReady).toBe(false);
    expect(cold.suspended).toBe(false);

    const latched = notePreparedParityMutualReady(cold);
    expect(latched.hadMutualReady).toBe(true);
    expect(notePreparedParityMutualReady(latched)).toBe(latched);
  });

  it('ready wobble: remote clear preserves latch and blocks sticky classic seed', () => {
    let state = notePreparedParityMutualReady(createPreparedParityHealthSnapshot());
    state = notePreparedParityRemoteReadyCleared(state);
    expect(state.hadMutualReady).toBe(true);
    expect(state.suspended).toBe(false);

    // Classic sticky seed must not re-pin prepared package media after the wobble.
    expect(shouldBlockPreparedClassicSeedFallthrough({
      hadMutualReady: state.hadMutualReady,
      suspended: state.suspended,
      parityActive: false,
      preparedPackageSegment: true,
    })).toBe(true);

    // While a live prepared plan still owns the epoch, do not block.
    expect(shouldBlockPreparedClassicSeedFallthrough({
      hadMutualReady: true,
      suspended: false,
      parityActive: true,
      preparedPackageSegment: true,
    })).toBe(false);

    // Non-package / pre-mutual paths stay classic-compatible.
    expect(shouldBlockPreparedClassicSeedFallthrough({
      hadMutualReady: false,
      suspended: false,
      parityActive: false,
      preparedPackageSegment: true,
    })).toBe(false);
    expect(shouldBlockPreparedClassicSeedFallthrough({
      hadMutualReady: true,
      suspended: false,
      parityActive: false,
      preparedPackageSegment: false,
    })).toBe(false);
  });

  it('ready wobble: post-mutual local Direct only after remote leaves the epoch', () => {
    // Preserve valid current-epoch owner: remote still ready → no local Direct flip.
    expect(shouldUsePreparedPostMutualLocalDirect({
      hadMutualReady: true,
      suspended: false,
      remoteStillReadyOnEpoch: true,
    })).toBe(false);

    // Actual no-peer fallback after remote ready clear.
    expect(shouldUsePreparedPostMutualLocalDirect({
      hadMutualReady: true,
      suspended: false,
      remoteStillReadyOnEpoch: false,
    })).toBe(true);

    expect(shouldUsePreparedPostMutualLocalDirect({
      hadMutualReady: false,
      suspended: false,
      remoteStillReadyOnEpoch: false,
    })).toBe(false);
  });

  it('revision/reset returns to initial not-yet-ready for a new map/room scope', () => {
    let state = notePreparedParityMutualReady(createPreparedParityHealthSnapshot());
    state = notePreparedParityRemoteReadyCleared(state);
    expect(state.hadMutualReady).toBe(true);

    const reset = resetPreparedParityHealth();
    expect(reset).toEqual(createPreparedParityHealthSnapshot());
    expect(shouldBlockPreparedClassicSeedFallthrough({
      hadMutualReady: reset.hadMutualReady,
      suspended: reset.suspended,
      parityActive: false,
      preparedPackageSegment: true,
    })).toBe(false);
    expect(shouldUsePreparedPostMutualLocalDirect({
      hadMutualReady: reset.hadMutualReady,
      suspended: reset.suspended,
      remoteStillReadyOnEpoch: false,
    })).toBe(false);
  });
});
