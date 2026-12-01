/** Trailing window used when guarding premature queue_ended on known-duration VOD. */
export const URL_QUEUE_ENDED_NEAR_END_MS = 2_000;

/**
 * Shared URL playback deadband (seconds): passive sync and guest startup catchup
 * only correct when the live/decoder gap exceeds this. Matches applyPlaybackToUrlVideo.
 */
export const URL_PLAYBACK_SYNC_DEADBAND_SEC = 1.2;

/** Near-EOF guard for startup catchup — do not seek into the final quarter-second. */
export const URL_STARTUP_CATCHUP_NEAR_END_SEC = 0.25;

export interface PendingUrlSeek {
  targetMs: number;
  expiresAt: number;
  acknowledged: boolean;
}

/**
 * Guest URL onPlaying startup catchup: only when live is materially ahead of the
 * decoder and not near EOF. Warm-resume skew (~0.5s) stays inside the 1.2s deadband.
 */
export function shouldApplyUrlStartupCatchup(args: {
  liveSec: number;
  currentSec: number;
  durationSec: number;
  minDeltaSec?: number;
  nearEndGuardSec?: number;
}): boolean {
  const minDeltaSec = args.minDeltaSec ?? URL_PLAYBACK_SYNC_DEADBAND_SEC;
  const nearEndGuardSec = args.nearEndGuardSec ?? URL_STARTUP_CATCHUP_NEAR_END_SEC;
  if (!Number.isFinite(args.liveSec) || !Number.isFinite(args.currentSec) || !Number.isFinite(args.durationSec)) {
    return false;
  }
  if (!(args.durationSec > 0) || !(minDeltaSec >= 0) || !(nearEndGuardSec >= 0)) return false;
  return args.liveSec - args.currentSec > minDeltaSec &&
    args.liveSec < args.durationSec - nearEndGuardSec;
}

/** Test-only classification of an intended HTMLMediaElement.currentTime write. */
export type UrlCurrentTimeWriteSource =
  | 'startup-catchup'
  | 'url-sync'
  | 'exact-seek'
  | 'other';

export type UrlCurrentTimeWriteDirection = 'forward' | 'backward' | 'none';

export interface UrlCurrentTimeWriteClass {
  source: UrlCurrentTimeWriteSource;
  fromSec: number;
  toSec: number;
  deltaSec: number;
  direction: UrlCurrentTimeWriteDirection;
}

/**
 * Classify a proposed currentTime assignment by signed delta.
 * Used by regression tests to separate intended write direction from observed
 * seeked() landings (e.g. warm resume predicted +0.52s vs observed −24ms).
 */
export function classifyUrlCurrentTimeWrite(args: {
  source: UrlCurrentTimeWriteSource;
  fromSec: number;
  toSec: number;
}): UrlCurrentTimeWriteClass {
  const fromSec = Number.isFinite(args.fromSec) ? args.fromSec : Number.NaN;
  const toSec = Number.isFinite(args.toSec) ? args.toSec : Number.NaN;
  const deltaSec = toSec - fromSec;
  let direction: UrlCurrentTimeWriteDirection = 'none';
  if (Number.isFinite(deltaSec) && deltaSec !== 0) {
    direction = deltaSec > 0 ? 'forward' : 'backward';
  }
  return {
    source: args.source,
    fromSec,
    toSec,
    deltaSec,
    direction,
  };
}

export function shouldHoldUrlSeek(
  pending: PendingUrlSeek | null,
  now: number,
  sample?: { positionMs: number; seeking: boolean },
): boolean {
  return pending !== null && now < pending.expiresAt &&
    (!sample || !pending.acknowledged || sample.seeking || Math.abs(sample.positionMs - pending.targetMs) > 1_200);
}

/** A seek event carries the requested timestamp, independent of client/server clock skew. */
export function resolvePlaybackAnchor(
  playback: { positionMs: number; anchorStartedAtMs?: number | null; anchorPositionMs?: number | null },
  receivedAtMs: number,
  exactSeek: boolean,
): { startedAtMs: number; positionMs: number; livePositionMs: number } {
  const startedAtMs = exactSeek ? receivedAtMs : playback.anchorStartedAtMs ?? receivedAtMs;
  const positionMs = Math.max(0, exactSeek ? playback.positionMs : playback.anchorPositionMs ?? playback.positionMs);
  return { startedAtMs, positionMs, livePositionMs: positionMs + Math.max(0, receivedAtMs - startedAtMs) };
}

/**
 * Passive URL sync:state is duration/advisory only.
 * Always carry canonical room playback — never an unready DOM currentTime≈0.
 */
export function buildUrlDurationAdvisorySync(args: {
  roomId: string;
  canonicalPaused: boolean;
  canonicalPositionMs: number;
  durationMs: number;
}): { roomId: string; paused: boolean; positionMs: number; durationMs: number } | null {
  if (!args.roomId) return null;
  if (!Number.isFinite(args.durationMs) || !(args.durationMs > 0)) return null;
  if (!Number.isFinite(args.canonicalPositionMs) || args.canonicalPositionMs < 0) return null;
  return {
    roomId: args.roomId,
    paused: Boolean(args.canonicalPaused),
    positionMs: Math.max(0, Math.round(args.canonicalPositionMs)),
    durationMs: Math.round(args.durationMs),
  };
}

/** Known-duration VOD must be near EOF before emitting room:queue_ended. Unknown duration stays permissive. */
export function shouldEmitQueueEndedForKnownDuration(args: {
  durationMs: number;
  canonicalPositionMs: number;
  nearEndMs?: number;
}): boolean {
  const nearEndMs = args.nearEndMs ?? URL_QUEUE_ENDED_NEAR_END_MS;
  if (!Number.isFinite(args.durationMs) || !(args.durationMs > 0)) return true;
  if (!Number.isFinite(args.canonicalPositionMs) || args.canonicalPositionMs < 0) return false;
  return args.canonicalPositionMs >= Math.max(0, args.durationMs - nearEndMs);
}

/** HTMLMediaElement.HAVE_CURRENT_DATA — enough to trust currentTime for pause atMs. */
const URL_PAUSE_HAVE_CURRENT_DATA = 2;

/**
 * URL media:pause atMs should freeze from the decoder clock, not wall-clock anchors.
 * Usable = present element with HAVE_CURRENT_DATA+ and finite nonnegative currentTime (zero allowed).
 */
export function resolveUrlPauseAtMs(args: {
  media: { currentTime: number; readyState: number } | null | undefined;
  fallbackMs: number;
}): number {
  const fallbackMs = Math.max(0, Math.round(args.fallbackMs));
  const media = args.media;
  if (!media) return fallbackMs;
  if (!(media.readyState >= URL_PAUSE_HAVE_CURRENT_DATA)) return fallbackMs;
  const currentTimeSec = media.currentTime;
  if (!Number.isFinite(currentTimeSec) || currentTimeSec < 0) return fallbackMs;
  return Math.round(currentTimeSec * 1000);
}
