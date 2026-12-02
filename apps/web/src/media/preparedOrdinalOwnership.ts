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
 * redefinition of v1. Disposable lab block ownership uses distinct
 * `block-v1:12:` epochs with `floor(ordinal/12)%2` contiguous groups so mixed
 * bare/fixed-seed peers cannot mutual-match. Playlist/init/bootstrap stay on
 * the existing seed path; ordinary HLS/MP4/live/legacy peers are unchanged.
 *
 * Lab Vite A/B limbs (default all off; any one enables split hello/ownership):
 * - VITE_WATCH_PREPARED_ORDINAL_SPLIT — bare even/odd ownership only
 * - VITE_WATCH_PREPARED_ORDINAL_BLOCK — contiguous 12-segment block ownership
 * - VITE_WATCH_PREPARED_PARITY_SUSPENSION — split + buffer-ahead suspension limb
 * - VITE_WATCH_PREPARED_FIXED_SEED — split with fixed-seed-v2: sole owner
 */

export type PreparedOwnerRoster = readonly [string, string];

/** Snapshot of the independent prepared-split lab Vite flags. */
export type PreparedSplitFlagMatrix = {
  ordinalSplit: boolean;
  ordinalBlock: boolean;
  paritySuspension: boolean;
  fixedSeed: boolean;
  /** True when any limb enables prepared split hello / ordinal ownership. */
  splitEnabled: boolean;
  /**
   * Bare hex epoch (even/odd). False when fixed-seed or block prefixes the epoch.
   * ORDINAL_SPLIT alone keeps this true while suspension stays independently off.
   */
  bareAlternatingEpoch: boolean;
  /** Contiguous block-v1:12 epoch while fixed-seed is not also selected. */
  blockEpoch: boolean;
};

type PreparedSplitViteEnv = {
  VITE_WATCH_PREPARED_ORDINAL_SPLIT?: unknown;
  VITE_WATCH_PREPARED_ORDINAL_BLOCK?: unknown;
  VITE_WATCH_PREPARED_PARITY_SUSPENSION?: unknown;
  VITE_WATCH_PREPARED_FIXED_SEED?: unknown;
};

/** Resolve the lab prepared-split flag matrix (defaults all off). */
export function resolvePreparedSplitFlagMatrix(
  env: PreparedSplitViteEnv = import.meta.env as PreparedSplitViteEnv,
): PreparedSplitFlagMatrix {
  const ordinalSplit = env.VITE_WATCH_PREPARED_ORDINAL_SPLIT === 'true';
  const ordinalBlock = env.VITE_WATCH_PREPARED_ORDINAL_BLOCK === 'true';
  const paritySuspension = env.VITE_WATCH_PREPARED_PARITY_SUSPENSION === 'true';
  const fixedSeed = env.VITE_WATCH_PREPARED_FIXED_SEED === 'true';
  const splitEnabled = ordinalSplit || ordinalBlock || paritySuspension || fixedSeed;
  return {
    ordinalSplit,
    ordinalBlock,
    paritySuspension,
    fixedSeed,
    splitEnabled,
    // Fixed-seed wins epoch shape when co-enabled so v1/v2 interop stays intact.
    bareAlternatingEpoch: splitEnabled && !fixedSeed && !ordinalBlock,
    blockEpoch: splitEnabled && ordinalBlock && !fixedSeed,
  };
}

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

/** Disposable contiguous-block lab size (N≈8–16 plan; fixed at 12 for this A/B). */
export const PREPARED_ORDINAL_BLOCK_SIZE = 12;

/** Distinct ready-epoch prefix: no mutual-match with bare or fixed-seed peers. */
export const PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX = `block-v1:${PREPARED_ORDINAL_BLOCK_SIZE}:`;

const PREPARED_READY_EPOCH_BODY_RE = /^[a-f0-9]{64}$/;
const PREPARED_READY_EPOCH_RE = /^(?:(?:fixed-seed-v(?:1|2):)|(?:block-v1:12:))?[a-f0-9]{64}$/;
const PREPARED_FIXED_SEED_PREFIX_RE = /^fixed-seed-v(?:1|2):/;

/** Accept alternating (64 hex), fixed-seed, or block-v1:12 epochs. */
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

/** True when the advertised epoch opted into contiguous 12-segment block ownership. */
export function isPreparedOrdinalBlockEpoch(value: string | null | undefined): boolean {
  return typeof value === 'string'
    && value.startsWith(PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX)
    && PREPARED_READY_EPOCH_BODY_RE.test(value.slice(PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX.length));
}

/** Stable opaque epoch for hello readiness (never a raw media URL). */
export function createPreparedSplitReadyEpoch(args: {
  roomId: string;
  /** Root-relative prepared index path from the room projection. */
  playbackMediaUrl: string;
  renditionRevision: number;
  /** When true, prefix with fixed-seed-v2: so mixed peers cannot mutual-match. */
  fixedSeed?: boolean;
  /**
   * When true (and fixedSeed is false), prefix with block-v1:12: for contiguous
   * block ownership. Ignored when fixedSeed wins the epoch shape.
   */
  ordinalBlock?: boolean;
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
  if (args.fixedSeed) return `${PREPARED_FIXED_SEED_EPOCH_PREFIX}${body}`;
  if (args.ordinalBlock) return `${PREPARED_ORDINAL_BLOCK_EPOCH_PREFIX}${body}`;
  return body;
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
 * Block-v1:12: floor(ordinal/12)%2 → slot.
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
  if (readyEpoch && isPreparedOrdinalBlockEpoch(readyEpoch)) {
    return roster[Math.floor(ordinal / PREPARED_ORDINAL_BLOCK_SIZE) % 2]!;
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
 * keep lexical slot0; block-v1:12 uses contiguous groups; unprefixed keep alternating.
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
