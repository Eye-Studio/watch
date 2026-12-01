/**
 * Optional prepared HLS playback projection from authorized room source snapshots.
 * Canonical mediaUrl remains queue/report/history/share/input identity; a validated
 * playbackMediaUrl is browser playback-only (HLS/native/peer fetch + cache epochs).
 */

export interface RoomSourcePlaybackProjection {
  mediaUrl?: string | null;
  playbackMediaUrl?: string | null;
  renditionRevision?: number | null;
}

export interface PreparedPlaybackDescriptor {
  /** Canonical queue/source identity (unchanged). */
  canonicalMediaUrl: string;
  /** Validated root-relative protected package path. */
  playbackMediaUrl: string;
  /** Positive safe integer revision / package version. */
  renditionRevision: number;
  /** Absolute same-origin URL for HLS/native/peer fetch. */
  effectivePlaybackUrl: string;
}

export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Accept only root-relative same-origin paths (no scheme, //, ?, #, .., backslash).
 * Returns absolute href or null when the form is ambiguous or unsafe.
 */
export function resolveSameOriginRootRelativePlaybackUrl(
  playbackMediaUrl: unknown,
  pageOrigin: string,
): string | null {
  if (typeof playbackMediaUrl !== 'string') return null;
  const raw = playbackMediaUrl;
  if (!raw || raw !== raw.trim()) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (
    raw.includes('\\')
    || raw.includes('://')
    || raw.includes('?')
    || raw.includes('#')
    || raw.includes('..')
  ) {
    return null;
  }
  const segments = raw.split('/');
  // '/a/b' → ['', 'a', 'b']; reject empty / '.' segments after the root slash.
  if (segments.length < 2 || segments.some((segment, index) => index > 0 && (segment === '' || segment === '.'))) {
    return null;
  }
  if (/[\u0000-\u001F\u007F]/.test(raw)) return null;

  let origin: string;
  try {
    origin = new URL(pageOrigin).origin;
  } catch {
    return null;
  }

  let absolute: URL;
  try {
    absolute = new URL(raw, origin);
  } catch {
    return null;
  }
  if (absolute.origin !== origin) return null;
  if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') return null;
  if (absolute.username || absolute.password) return null;
  if (absolute.search || absolute.hash) return null;
  // Round-trip path must match the supplied root-relative form exactly.
  if (absolute.pathname !== raw) return null;
  return absolute.href;
}

/**
 * Atomically resolve a prepared descriptor from a source snapshot.
 * Both playbackMediaUrl and renditionRevision must be present and valid together;
 * legacy omission or any incomplete/invalid pair yields null (use canonical URL).
 */
export function resolvePreparedPlaybackDescriptor(
  source: RoomSourcePlaybackProjection,
  pageOrigin: string,
): PreparedPlaybackDescriptor | null {
  const canonical = typeof source.mediaUrl === 'string' ? source.mediaUrl : '';
  if (!canonical) return null;

  const hasPlaybackUrl = source.playbackMediaUrl != null && String(source.playbackMediaUrl).length > 0;
  const hasRevision = source.renditionRevision != null;
  if (!hasPlaybackUrl && !hasRevision) return null;

  if (!isPositiveSafeInteger(source.renditionRevision)) return null;
  if (typeof source.playbackMediaUrl !== 'string') return null;
  const effectivePlaybackUrl = resolveSameOriginRootRelativePlaybackUrl(
    source.playbackMediaUrl,
    pageOrigin,
  );
  if (!effectivePlaybackUrl) return null;

  return {
    canonicalMediaUrl: canonical,
    playbackMediaUrl: source.playbackMediaUrl,
    renditionRevision: source.renditionRevision,
    effectivePlaybackUrl,
  };
}

export function preparedPlaybackDescriptorsEqual(
  a: PreparedPlaybackDescriptor | null | undefined,
  b: PreparedPlaybackDescriptor | null | undefined,
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return (
    a.canonicalMediaUrl === b.canonicalMediaUrl
    && a.playbackMediaUrl === b.playbackMediaUrl
    && a.renditionRevision === b.renditionRevision
    && a.effectivePlaybackUrl === b.effectivePlaybackUrl
  );
}

/** Playback-only URL: prepared absolute when valid, otherwise canonical. */
export function effectiveUrlMediaUrl(
  canonicalMediaUrl: string | null | undefined,
  prepared: PreparedPlaybackDescriptor | null | undefined,
): string | null {
  if (prepared && prepared.canonicalMediaUrl === canonicalMediaUrl) return prepared.effectivePlaybackUrl;
  return canonicalMediaUrl ?? null;
}

/**
 * Cache / transport / recipe epoch. Same absolute playback URL with a changed
 * renditionRevision is a distinct epoch.
 */
export function playbackMediaCacheEpoch(
  roomId: string | null | undefined,
  effectiveMediaUrl: string | null | undefined,
  renditionRevision: number | null | undefined,
): string | null {
  if (!roomId || !effectiveMediaUrl) return null;
  const revision = isPositiveSafeInteger(renditionRevision) ? renditionRevision : 0;
  return `${roomId}\u0000${effectiveMediaUrl}\u0000${revision}`;
}

/**
 * Same URL playback identity for remount/seek gating: canonical mediaUrl plus
 * the resolved prepared descriptor (including absence on legacy servers).
 */
export function isSamePreparedUrlSource(
  currentCanonical: string | null | undefined,
  currentPrepared: PreparedPlaybackDescriptor | null | undefined,
  nextSource: RoomSourcePlaybackProjection,
  pageOrigin: string,
): boolean {
  if (currentCanonical == null || currentCanonical !== nextSource.mediaUrl) return false;
  const nextPrepared = resolvePreparedPlaybackDescriptor(
    { ...nextSource, mediaUrl: nextSource.mediaUrl },
    pageOrigin,
  );
  return preparedPlaybackDescriptorsEqual(currentPrepared ?? null, nextPrepared);
}
