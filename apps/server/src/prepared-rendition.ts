import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import * as path from 'node:path';
import type { RoomSourceState } from './cinema-room.service';

/** Operator map entry: opaque package id + positive immutable version. */
export interface TrustedPreparedRenditionPackage {
  packageId: string;
  version: number;
}

/**
 * Opt-in operator config. Absent/empty env → disabled.
 * When present, the entire document is validated strictly (fail closed).
 * Projection and serving require a valid absolute local packages root.
 */
export interface TrustedPreparedRenditionConfig {
  /** Fixed same-origin protected route prefix (trailing slash). */
  routePrefix: string;
  /** Absolute resolved local packages root (read-only serving). */
  packagesRoot: string;
  /** Exact SHA-256 (lowercase hex) of canonical mediaUrl → package. */
  byMediaUrlSha256: ReadonlyMap<string, TrustedPreparedRenditionPackage>;
}

export type AuthorizedProjectedRoomSource = RoomSourceState & {
  playbackMediaUrl?: string;
  renditionRevision?: number;
};

export const FIXED_PREPARED_RENDITIONS_ROUTE_PREFIX = '/api/prepared-renditions/';
export const TRUSTED_PREPARED_RENDITIONS_ENV = 'WATCH_TRUSTED_PREPARED_RENDITIONS_JSON';
export const TRUSTED_PREPARED_RENDITIONS_ROOT_ENV = 'WATCH_TRUSTED_PREPARED_RENDITIONS_ROOT';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
export const PACKAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
/** Matches CinemaRoomService.roomToken(): randomBytes(6).toString('base64url'). */
export const ROOM_ID_RE = /^[A-Za-z0-9_-]{8}$/;
export const PLAYLIST_NAME = 'index.m3u8';
export const INIT_NAME = 'init.mp4';
export const MANIFEST_NAME = 'manifest.json';
export const SEGMENT_FILE_RE = /^seg_(\d{5})\.m4s$/;

export class TrustedPreparedRenditionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrustedPreparedRenditionConfigError';
  }
}

/** Exact SHA-256 of the canonical mediaUrl string (utf8), lowercase hex. */
export function mediaUrlSha256(mediaUrl: string): string {
  return createHash('sha256').update(mediaUrl, 'utf8').digest('hex');
}

function assertPlainObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TrustedPreparedRenditionConfigError(`${label} must be a JSON object`);
  }
}

function parsePackageEntry(raw: unknown, key: string): TrustedPreparedRenditionPackage {
  assertPlainObject(raw, `packages[${key}]`);
  const keys = Object.keys(raw);
  if (keys.some((k) => k !== 'packageId' && k !== 'version')) {
    throw new TrustedPreparedRenditionConfigError(
      `packages[${key}] may only contain packageId and version`,
    );
  }
  const packageId = raw.packageId;
  const version = raw.version;
  if (typeof packageId !== 'string' || !PACKAGE_ID_RE.test(packageId)) {
    throw new TrustedPreparedRenditionConfigError(
      `packages[${key}].packageId must be an opaque safe path id`,
    );
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new TrustedPreparedRenditionConfigError(
      `packages[${key}].version must be a positive integer`,
    );
  }
  return { packageId, version };
}

/**
 * Parse operator env JSON (package map only). `undefined` / blank → disabled (`null`).
 * routePrefix is fixed server-side; unknown fields fail closed.
 */
export function parseTrustedPreparedRenditionConfig(
  raw: string | undefined | null,
): { byMediaUrlSha256: ReadonlyMap<string, TrustedPreparedRenditionPackage> } | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new TrustedPreparedRenditionConfigError('trusted prepared rendition config is not valid JSON');
  }
  assertPlainObject(parsed, 'trusted prepared rendition config');

  const allowedRoots = new Set(['byMediaUrlSha256']);
  for (const key of Object.keys(parsed)) {
    if (!allowedRoots.has(key)) {
      throw new TrustedPreparedRenditionConfigError('unknown prepared rendition config field');
    }
  }
  if (!('byMediaUrlSha256' in parsed)) {
    throw new TrustedPreparedRenditionConfigError('config requires byMediaUrlSha256');
  }

  assertPlainObject(parsed.byMediaUrlSha256, 'byMediaUrlSha256');

  const byMediaUrlSha256 = new Map<string, TrustedPreparedRenditionPackage>();
  for (const [sha, entry] of Object.entries(parsed.byMediaUrlSha256)) {
    if (!SHA256_HEX_RE.test(sha)) {
      throw new TrustedPreparedRenditionConfigError(
        'byMediaUrlSha256 keys must be lowercase 64-char hex SHA-256 digests',
      );
    }
    byMediaUrlSha256.set(sha, parsePackageEntry(entry, sha));
  }

  return { byMediaUrlSha256 };
}

/**
 * Validate absolute local packages root. Blank → null (feature stays disabled).
 * Set-but-invalid fails closed.
 */
export function parseTrustedPreparedRenditionsRoot(
  raw: string | undefined | null,
): string | null {
  if (raw == null) return null;
  if (!raw.trim()) return null;
  if (raw.trim() !== raw) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root must not have surrounding whitespace',
    );
  }
  if (raw.includes('\0')) {
    throw new TrustedPreparedRenditionConfigError('prepared renditions root contains a NUL byte');
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.includes('://')) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root must be a local filesystem path (no URL/network)',
    );
  }
  if (!path.isAbsolute(raw)) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root must be an absolute local path',
    );
  }

  let resolved: string;
  try {
    resolved = path.resolve(raw);
  } catch {
    throw new TrustedPreparedRenditionConfigError('prepared renditions root could not be resolved');
  }

  let st;
  try {
    st = lstatSync(resolved);
  } catch {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root does not exist or is not readable',
    );
  }
  if (st.isSymbolicLink()) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root must not be a symbolic link',
    );
  }
  if (!st.isDirectory()) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root must be a local directory',
    );
  }
  return realpathSync(resolved);
}

/** Build enabled config from a validated package map + absolute root. */
export function buildTrustedPreparedRenditionConfig(
  packages: { byMediaUrlSha256: ReadonlyMap<string, TrustedPreparedRenditionPackage> },
  packagesRoot: string,
): TrustedPreparedRenditionConfig {
  return {
    routePrefix: FIXED_PREPARED_RENDITIONS_ROUTE_PREFIX,
    packagesRoot,
    byMediaUrlSha256: packages.byMediaUrlSha256,
  };
}

/**
 * Load from process env; disabled when map or root unset.
 * Invalid values fail closed (throw). Incomplete pair (only one set) fails closed.
 */
export function loadTrustedPreparedRenditionConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): TrustedPreparedRenditionConfig | null {
  const packages = parseTrustedPreparedRenditionConfig(env[TRUSTED_PREPARED_RENDITIONS_ENV]);
  const rootRaw = env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
  const rootSet = rootRaw != null && rootRaw.trim() !== '';
  const mapSet = packages != null;

  if (!mapSet && !rootSet) return null;
  if (!mapSet || !rootSet) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions require both WATCH_TRUSTED_PREPARED_RENDITIONS_JSON and WATCH_TRUSTED_PREPARED_RENDITIONS_ROOT',
    );
  }

  const packagesRoot = parseTrustedPreparedRenditionsRoot(rootRaw);
  if (!packagesRoot) {
    throw new TrustedPreparedRenditionConfigError(
      'prepared renditions root must be a valid absolute local directory',
    );
  }
  return buildTrustedPreparedRenditionConfig(packages, packagesRoot);
}

export function derivePreparedPlaybackMediaUrl(
  roomId: string,
  packageId: string,
  version: number,
): string {
  return `${FIXED_PREPARED_RENDITIONS_ROUTE_PREFIX}${roomId}/${packageId}/${version}/${PLAYLIST_NAME}`;
}

export function lookupTrustedPreparedRendition(
  config: TrustedPreparedRenditionConfig | null | undefined,
  mediaUrl: string | undefined,
): TrustedPreparedRenditionPackage | null {
  if (!config || typeof mediaUrl !== 'string' || !mediaUrl) return null;
  return config.byMediaUrlSha256.get(mediaUrlSha256(mediaUrl)) ?? null;
}

/**
 * Authorized room-socket projection only. Preserves every canonical source
 * field and optionally attaches room-scoped playbackMediaUrl + renditionRevision.
 * Never mutates the input; never invents absolute/signed URLs.
 * Gated on a fully enabled config (map + trusted local root).
 */
export function projectAuthorizedRoomSource(
  source: RoomSourceState,
  config: TrustedPreparedRenditionConfig | null | undefined,
  roomId: string,
): AuthorizedProjectedRoomSource {
  const projected: AuthorizedProjectedRoomSource = { ...source };
  if (!config || typeof roomId !== 'string' || !roomId) return projected;
  const hit = source.sourceType === 'url'
    ? lookupTrustedPreparedRendition(config, source.mediaUrl)
    : null;
  if (!hit) return projected;
  projected.playbackMediaUrl = derivePreparedPlaybackMediaUrl(
    roomId,
    hit.packageId,
    hit.version,
  );
  projected.renditionRevision = hit.version;
  return projected;
}

export function isAllowedPreparedRenditionFileName(
  fileName: string,
  segmentCount: number,
): boolean {
  if (fileName === PLAYLIST_NAME || fileName === INIT_NAME) return true;
  const match = SEGMENT_FILE_RE.exec(fileName);
  if (!match) return false;
  if (!Number.isSafeInteger(segmentCount) || segmentCount < 1) return false;
  const index = Number(match[1]);
  return index >= 0 && index < segmentCount;
}
