import { segmentQueryHash } from './segmentQueryHash';

/**
 * Experimental Web-only prepared HLS origin-owner split.
 * Exactly two signed-in roster slots share media ordinals after both advertise
 * the same opaque ready epoch. Default ownership alternates by parity; opt-in
 * fixed-seed prefixes the epoch and binds every ordinal to one sole owner.
 * `fixed-seed-v2` prefers the classic canonical first-member seed while that
 * peer remains on the roster (same id both browsers already share from the
 * server); lexical slot0 is only the departure fallback. Exact epoch equality
 * isolates v2 from Android lab `fixed-seed-v1` lexical slot0 — no unilateral
 * redefinition of v1. Playlist/init/bootstrap stay on the existing seed path;
 * ordinary HLS/MP4/live/legacy peers are unchanged.
 */

export type PreparedOwnerRoster = readonly [string, string];

export type PreparedOrdinalOriginPlan = {
  owner: string;
  local: string;
  role: 'local' | 'remote';
  roster: PreparedOwnerRoster;
};

/**
 * Wire opt-in marker for sticky sole-CDN that prefers classic roomMembers[0]
 * while present. Exact epoch string equality gates mixed versions (including
 * legacy Android lab `fixed-seed-v1:` lexical slot0).
 */
export const PREPARED_FIXED_SEED_EPOCH_PREFIX = 'fixed-seed-v2:';

/** Legacy Android/web lab prefix: lexical roster slot0 only — do not redefine. */
export const PREPARED_FIXED_SEED_V1_EPOCH_PREFIX = 'fixed-seed-v1:';

const PREPARED_READY_EPOCH_BODY_RE = /^[a-f0-9]{64}$/;
const PREPARED_READY_EPOCH_RE = /^(?:fixed-seed-v(?:1|2):)?[a-f0-9]{64}$/;
const PREPARED_FIXED_SEED_PREFIX_RE = /^fixed-seed-v(?:1|2):/;

/** Accept alternating (64 hex) or fixed-seed (`fixed-seed-v1|v2:` + 64 hex) epochs. */
export function isPreparedReadyEpoch(value: string | null | undefined): value is string {
  return typeof value === 'string' && PREPARED_READY_EPOCH_RE.test(value);
}

/** True when the advertised epoch opted into fixed sole-owner mode (v1 or v2). */
export function isPreparedFixedSeedEpoch(value: string | null | undefined): boolean {
  if (typeof value !== 'string' || !PREPARED_FIXED_SEED_PREFIX_RE.test(value)) return false;
  const body = value.replace(PREPARED_FIXED_SEED_PREFIX_RE, '');
  return PREPARED_READY_EPOCH_BODY_RE.test(body);
}

/** v2: classic-seed preference while active. v1 stays lexical-only under its own epoch. */
export function isPreparedFixedSeedV2Epoch(value: string | null | undefined): boolean {
  return typeof value === 'string'
    && value.startsWith(PREPARED_FIXED_SEED_EPOCH_PREFIX)
    && PREPARED_READY_EPOCH_BODY_RE.test(value.slice(PREPARED_FIXED_SEED_EPOCH_PREFIX.length));
}

/** Stable opaque epoch for hello readiness (never a raw media URL). */
export function createPreparedSplitReadyEpoch(args: {
  roomId: string;
  /** Root-relative prepared index path from the room projection. */
  playbackMediaUrl: string;
  renditionRevision: number;
  /** When true, prefix with fixed-seed-v2: so mixed peers cannot mutual-match. */
  fixedSeed?: boolean;
}): string | null {
  const { roomId, playbackMediaUrl, renditionRevision } = args;
  if (!roomId || !playbackMediaUrl || !Number.isSafeInteger(renditionRevision) || renditionRevision < 1) {
    return null;
  }
  if (!playbackMediaUrl.startsWith('/') || playbackMediaUrl.includes('?') || playbackMediaUrl.includes('#')) {
    return null;
  }
  const body = segmentQueryHash(`${roomId}\0${playbackMediaUrl}\0${renditionRevision}`);
  if (!body || !PREPARED_READY_EPOCH_BODY_RE.test(body)) return null;
  return args.fixedSeed ? `${PREPARED_FIXED_SEED_EPOCH_PREFIX}${body}` : body;
}

/** Authoritative trusted roster: exactly two distinct sorted socket IDs. */
export function buildPreparedOwnerRoster(
  signedInSocketIds: readonly string[],
): PreparedOwnerRoster | null {
  const sorted = [...new Set(
    signedInSocketIds.filter((id): id is string => typeof id === 'string' && id.length > 0),
  )].sort();
  if (sorted.length !== 2) return null;
  return [sorted[0]!, sorted[1]!];
}

export function isPreparedMediaOrdinal(ordinal: number): boolean {
  return Number.isInteger(ordinal) && ordinal >= 0;
}

/**
 * Deterministic owner from stable roster slots.
 * Default: even → slot 0, odd → slot 1.
 * Fixed-seed v2: classic preferredOwnerId while still on the roster; else lexical slot0.
 * Fixed-seed v1 (legacy): lexical slot0 only — never apply preferredOwnerId under v1.
 */
export function selectPreparedOrdinalOwner(
  roster: PreparedOwnerRoster,
  ordinal: number,
  readyEpoch?: string | null,
  preferredOwnerId?: string | null,
): string {
  if (!isPreparedMediaOrdinal(ordinal)) {
    throw new RangeError('Prepared ordinal owner requires a non-negative media ordinal');
  }
  if (readyEpoch && isPreparedFixedSeedEpoch(readyEpoch)) {
    if (
      isPreparedFixedSeedV2Epoch(readyEpoch)
      && preferredOwnerId
      && roster.includes(preferredOwnerId)
    ) {
      return preferredOwnerId;
    }
    return roster[0]!;
  }
  return roster[ordinal % 2]!;
}

/** Media fMP4 only — not init, live, or undefined/ordinary scope. */
export function isPreparedSplitFragmentEligible(args: {
  ordinal: number;
  isInitializationSegment?: boolean;
  live?: boolean;
  /** Same-package immutable contiguous fragment already validated locally. */
  samePackageMediaFragment: boolean;
}): boolean {
  if (args.isInitializationSegment || args.live) return false;
  if (!args.samePackageMediaFragment) return false;
  return isPreparedMediaOrdinal(args.ordinal);
}

/**
 * Activate prepared ownership only when the trusted two-peer roster is ready
 * for the same opaque epoch and the fragment is prepared media-eligible.
 * Mismatched/legacy/undefined readiness returns null (caller keeps seed election).
 * Fixed-seed v2 prefers preferredOwnerId while in roster; v1 / missing preferred
 * keep lexical slot0; unprefixed keep alternating.
 */
export function resolvePreparedOrdinalOrigin(args: {
  localId: string;
  signedInSocketIds: readonly string[];
  ordinal: number;
  readyEpoch: string | null;
  /** Direct peers that opted into preparedSplit and advertised this epoch. */
  readyPeerIds: readonly string[];
  mediaEligible: boolean;
  /**
   * Classic canonical first-member / activeMovieSeed id shared by both browsers
   * from server membership. Used only under fixed-seed-v2 while still on roster.
   */
  preferredOwnerId?: string | null;
}): PreparedOrdinalOriginPlan | null {
  if (!args.mediaEligible || !args.readyEpoch || !args.localId) return null;
  if (!isPreparedReadyEpoch(args.readyEpoch)) return null;
  if (!isPreparedMediaOrdinal(args.ordinal)) return null;

  const roster = buildPreparedOwnerRoster(args.signedInSocketIds);
  if (!roster || !roster.includes(args.localId)) return null;

  const other = roster[0] === args.localId ? roster[1]! : roster[0]!;
  if (!args.readyPeerIds.includes(other)) return null;

  // Roster is exactly two; reject if an extra ready peer outside the roster appears.
  if (args.readyPeerIds.some((id) => id !== other && id !== args.localId)) return null;

  const owner = selectPreparedOrdinalOwner(
    roster,
    args.ordinal,
    args.readyEpoch,
    args.preferredOwnerId,
  );
  return {
    owner,
    local: args.localId,
    role: owner === args.localId ? 'local' : 'remote',
    roster,
  };
}

/**
 * Gate parallel follower Direct while a prepared ordinal-split plan is live.
 * Legacy/mismatch (`role == null`) never blocks — callers keep ordinary Direct
 * recovery. Local owners block a second raw Direct hedge (single-flight provide
 * remains the admission path). Remote owners keep blocking after a finished miss
 * while the same mutual-ready plan/epoch is still live so fixed-seed sole-CDN
 * cannot open dual CDN; sole-origin failure recovery is `role → null` after
 * ready clear / lease retire (not a post-miss Direct hedge).
 */
export function preparedSplitBlocksLocalDirect(args: {
  role: 'local' | 'remote' | null;
  /** True while a remote allowOrigin request may still be admitted or in flight. */
  remoteRequestCouldBeAdmitted?: boolean;
  /** Roster/epoch churn — always block until authority settles. */
  authorityUncertain?: boolean;
}): boolean {
  if (args.authorityUncertain) return true;
  if (args.role == null) return false;
  if (args.role === 'local') return true;
  // Remote plan still live: block follower Direct even after a finished miss.
  // Parameter retained for Android-parity call sites; a live remote role alone
  // is enough to block dual CDN under fixed-seed sole ownership.
  void args.remoteRequestCouldBeAdmitted;
  return true;
}

/**
 * Explicit health-suspension miss text from cooperative owner/cache paths.
 * Authorizes one coalesced loader Direct even if cooperativeOrigin has not yet
 * flipped to null after lease retire. Ordinary timeouts/mismatches must not match.
 */
export function isPreparedParitySuspensionMissReason(reason: string): boolean {
  return typeof reason === 'string' && /Prepared parity suspended/i.test(reason);
}
