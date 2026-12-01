import { describe, expect, it } from 'vitest';
import {
  buildUrlDurationAdvisorySync,
  classifyUrlCurrentTimeWrite,
  resolvePlaybackAnchor,
  resolveUrlPauseAtMs,
  shouldApplyUrlStartupCatchup,
  shouldEmitQueueEndedForKnownDuration,
  shouldHoldUrlSeek,
  URL_PLAYBACK_SYNC_DEADBAND_SEC,
} from '../src/media/urlPlaybackSync';

describe('explicit URL seeks', () => {
  it('uses the requested position even if the browser clock is ten seconds ahead', () => {
    const playback = { positionMs: 40_000, anchorPositionMs: 40_000, anchorStartedAtMs: 100_000 };
    expect(resolvePlaybackAnchor(playback, 110_000, true)).toEqual({
      startedAtMs: 110_000,
      positionMs: 40_000,
      livePositionMs: 40_000,
    });
    expect(resolvePlaybackAnchor(playback, 110_000, false).livePositionMs).toBe(50_000);
  });

  it('ignores the previous decoder position through server acknowledgement and seek completion', () => {
    const pending = { targetMs: 40_000, expiresAt: 8_000, acknowledged: false };
    expect(shouldHoldUrlSeek(pending, 150, { positionMs: 50_000, seeking: false })).toBe(true);
    const acknowledged = { ...pending, acknowledged: true };
    expect(shouldHoldUrlSeek(acknowledged, 400, { positionMs: 50_000, seeking: false })).toBe(true);
    expect(shouldHoldUrlSeek(acknowledged, 500, { positionMs: 40_000, seeking: true })).toBe(true);
    expect(shouldHoldUrlSeek(acknowledged, 600, { positionMs: 40_000, seeking: false })).toBe(false);
    expect(shouldHoldUrlSeek(pending, 8_000, { positionMs: 50_000, seeking: false })).toBe(false);
  });
});

describe('urlPlaybackSync advisory helpers', () => {
  it('builds duration advisory from canonical room clock, never raw DOM zero', () => {
    expect(
      buildUrlDurationAdvisorySync({
        roomId: 'room-1',
        canonicalPaused: false,
        canonicalPositionMs: 200_000,
        durationMs: 3_600_000,
      }),
    ).toEqual({
      roomId: 'room-1',
      paused: false,
      positionMs: 200_000,
      durationMs: 3_600_000,
    });
  });

  it('rejects non-positive duration so remount metadata cannot emit empty sync', () => {
    expect(
      buildUrlDurationAdvisorySync({
        roomId: 'room-1',
        canonicalPaused: true,
        canonicalPositionMs: 0,
        durationMs: 0,
      }),
    ).toBeNull();
  });

  it('suppresses queue_ended when known-duration VOD is not near end', () => {
    expect(
      shouldEmitQueueEndedForKnownDuration({
        durationMs: 200_000,
        canonicalPositionMs: 1_000,
      }),
    ).toBe(false);
    expect(
      shouldEmitQueueEndedForKnownDuration({
        durationMs: 200_000,
        canonicalPositionMs: 199_000,
      }),
    ).toBe(true);
  });

  it('allows queue_ended when duration is unknown', () => {
    expect(
      shouldEmitQueueEndedForKnownDuration({
        durationMs: 0,
        canonicalPositionMs: 0,
      }),
    ).toBe(true);
  });
});

describe('shouldApplyUrlStartupCatchup', () => {
  it('suppresses warm-resume skew inside the 1.2s URL sync deadband', () => {
    // Observed guest resume: live≈578.963, decoder≈578.439 → +0.524s < 1.2s.
    expect(
      shouldApplyUrlStartupCatchup({
        liveSec: 578.963,
        currentSec: 578.439,
        durationSec: 7_200,
      }),
    ).toBe(false);
    expect(URL_PLAYBACK_SYNC_DEADBAND_SEC).toBe(1.2);
  });

  it('still catches true cold/late join lag beyond the deadband', () => {
    expect(
      shouldApplyUrlStartupCatchup({
        liveSec: 50,
        currentSec: 10,
        durationSec: 7_200,
      }),
    ).toBe(true);
  });

  it('rejects catchup near EOF', () => {
    expect(
      shouldApplyUrlStartupCatchup({
        liveSec: 100,
        currentSec: 10,
        durationSec: 100.2,
      }),
    ).toBe(false);
  });

  it('rejects non-finite or non-positive duration inputs', () => {
    expect(
      shouldApplyUrlStartupCatchup({
        liveSec: 50,
        currentSec: 10,
        durationSec: 0,
      }),
    ).toBe(false);
    expect(
      shouldApplyUrlStartupCatchup({
        liveSec: Number.NaN,
        currentSec: 10,
        durationSec: 7_200,
      }),
    ).toBe(false);
  });
});

describe('classifyUrlCurrentTimeWrite (test-only)', () => {
  it('labels the warm-resume startup catchup proposal as forward +0.52s, not the observed −24ms seeked landing', () => {
    // Intended onPlaying assignment if the legacy 0.35 threshold fired:
    const intended = classifyUrlCurrentTimeWrite({
      source: 'startup-catchup',
      fromSec: 578.439,
      toSec: 578.963,
    });
    expect(intended.direction).toBe('forward');
    expect(intended.deltaSec).toBeCloseTo(0.524, 3);
    expect(intended.source).toBe('startup-catchup');

    // Observed seeked@578.415 after playing@578.439 is backwards — do not conflate
    // that landing with the startup-catchup write proposal when claiming causality.
    const observedLanding = classifyUrlCurrentTimeWrite({
      source: 'other',
      fromSec: 578.439,
      toSec: 578.415,
    });
    expect(observedLanding.direction).toBe('backward');
    expect(observedLanding.deltaSec).toBeCloseTo(-0.024, 3);
    expect(intended.direction).not.toBe(observedLanding.direction);
  });

  it('keeps exact seeks classified independently of warm-resume suppression', () => {
    const exact = classifyUrlCurrentTimeWrite({
      source: 'exact-seek',
      fromSec: 100,
      toSec: 40,
    });
    expect(exact.source).toBe('exact-seek');
    expect(exact.direction).toBe('backward');
    // Explicit seeks still apply via applyPlaybackToUrlVideo(exactSeek=true);
    // startup catchup gating must not block them.
    expect(
      shouldApplyUrlStartupCatchup({
        liveSec: 40,
        currentSec: 100,
        durationSec: 7_200,
      }),
    ).toBe(false);
  });
});

describe('resolveUrlPauseAtMs', () => {
  const HAVE_CURRENT_DATA = 2;
  const HAVE_METADATA = 1;

  it('uses buffered decoder currentTime when it lags the wall-clock fallback', () => {
    expect(
      resolveUrlPauseAtMs({
        media: { currentTime: 91.2, readyState: HAVE_CURRENT_DATA },
        fallbackMs: 98_000,
      }),
    ).toBe(91_200);
  });

  it('accepts valid decoder zero instead of falling back to live anchors', () => {
    expect(
      resolveUrlPauseAtMs({
        media: { currentTime: 0, readyState: HAVE_CURRENT_DATA },
        fallbackMs: 12_000,
      }),
    ).toBe(0);
  });

  it('falls back when media is absent or unusable', () => {
    expect(resolveUrlPauseAtMs({ media: null, fallbackMs: 45_500.7 })).toBe(45_501);
    expect(
      resolveUrlPauseAtMs({
        media: { currentTime: 40, readyState: HAVE_METADATA },
        fallbackMs: 50_000,
      }),
    ).toBe(50_000);
    expect(
      resolveUrlPauseAtMs({
        media: { currentTime: Number.NaN, readyState: HAVE_CURRENT_DATA },
        fallbackMs: 50_000,
      }),
    ).toBe(50_000);
    expect(
      resolveUrlPauseAtMs({
        media: { currentTime: -1, readyState: HAVE_CURRENT_DATA },
        fallbackMs: 50_000,
      }),
    ).toBe(50_000);
  });
});
