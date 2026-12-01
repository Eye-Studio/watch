/**
 * Fixed-seed post-mutual readiness latch (narrow FIXED_SEED path).
 * Tracks whether a prepared pair was mutually ready in the current
 * map/revision/room scope so adapters can refuse sticky classic-seed
 * fallthrough after a ready wobble. Parity suspension / buffer sampling
 * is intentionally not wired here.
 */

export type PreparedParityHealthSnapshot = {
  /** True after the pair was mutually Direct parity-ready at least once this scope. */
  hadMutualReady: boolean;
  /**
   * Local health suspension limb. Always false while suspension sampling is off;
   * retained so gate helpers stay signature-compatible with the full parity path.
   */
  suspended: boolean;
};

export function createPreparedParityHealthSnapshot(): PreparedParityHealthSnapshot {
  return {
    hadMutualReady: false,
    suspended: false,
  };
}

/** Mark that both peers shared the same ready epoch under Direct parity. */
export function notePreparedParityMutualReady(
  state: PreparedParityHealthSnapshot,
): PreparedParityHealthSnapshot {
  if (state.hadMutualReady) return state;
  return { ...state, hadMutualReady: true };
}

/**
 * Remote ready clear invalidates owner leases elsewhere; preserve the latch so
 * adapters refuse sticky classic seed fallthrough for this scope.
 */
export function notePreparedParityRemoteReadyCleared(
  state: PreparedParityHealthSnapshot,
): PreparedParityHealthSnapshot {
  return state;
}

/** Source / room / roster / revision lifecycle: drop latch (initial not-yet-ready). */
export function resetPreparedParityHealth(): PreparedParityHealthSnapshot {
  return createPreparedParityHealthSnapshot();
}

/**
 * After a prior mutual ready epoch, prepared package media must not fall through
 * parity to sticky classic remote-seed allowOrigin (suspension or remote clear).
 */
export function shouldBlockPreparedClassicSeedFallthrough(args: {
  hadMutualReady: boolean;
  suspended: boolean;
  parityActive: boolean;
  preparedPackageSegment: boolean;
}): boolean {
  if (!args.preparedPackageSegment) return false;
  if (!args.hadMutualReady) return false;
  if (args.parityActive) return false;
  void args.suspended;
  return true;
}

/**
 * Post-mutual local-Direct plan (cache→local HTTP without sticky classic seed).
 * Allowed after remote ready clear (or health suspend when that limb is on).
 * Blocked while the peer still advertises the same ready epoch so fixed-seed
 * sole ownership cannot flip the follower into a parallel local CDN owner.
 */
export function shouldUsePreparedPostMutualLocalDirect(args: {
  hadMutualReady: boolean;
  suspended: boolean;
  /** Peer still listed for `availablePreparedSplitPeers(localEpoch)`. */
  remoteStillReadyOnEpoch: boolean;
}): boolean {
  if (!args.hadMutualReady) return false;
  if (args.suspended) return true;
  if (args.remoteStillReadyOnEpoch) return false;
  return true;
}
