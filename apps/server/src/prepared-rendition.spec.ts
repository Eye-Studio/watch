import { realpathSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  buildTrustedPreparedRenditionConfig,
  derivePreparedPlaybackMediaUrl,
  FIXED_PREPARED_RENDITIONS_ROUTE_PREFIX,
  isAllowedPreparedRenditionFileName,
  loadTrustedPreparedRenditionConfigFromEnv,
  lookupTrustedPreparedRendition,
  mediaUrlSha256,
  parseTrustedPreparedRenditionConfig,
  parseTrustedPreparedRenditionsRoot,
  projectAuthorizedRoomSource,
  TRUSTED_PREPARED_RENDITIONS_ENV,
  TRUSTED_PREPARED_RENDITIONS_ROOT_ENV,
  TrustedPreparedRenditionConfigError,
} from './prepared-rendition';

describe('trusted prepared rendition mapping', () => {
  const mediaUrl = 'https://cdn.example/movie.mp4?token=secret';
  const sha = mediaUrlSha256(mediaUrl);
  const roomId = 'Ab12_-Cd';

  const validConfigJson = JSON.stringify({
    byMediaUrlSha256: {
      [sha]: { packageId: 'pkg_opaque_1', version: 3 },
    },
  });

  let packagesRoot: string;
  const previousJson = process.env[TRUSTED_PREPARED_RENDITIONS_ENV];
  const previousRoot = process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];

  beforeEach(() => {
    packagesRoot = mkdtempSync(path.join(tmpdir(), 'watch-prepared-root-'));
  });

  afterEach(() => {
    rmSync(packagesRoot, { recursive: true, force: true });
    if (previousJson === undefined) delete process.env[TRUSTED_PREPARED_RENDITIONS_ENV];
    else process.env[TRUSTED_PREPARED_RENDITIONS_ENV] = previousJson;
    if (previousRoot === undefined) delete process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
    else process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV] = previousRoot;
  });

  function enabledConfig() {
    const packages = parseTrustedPreparedRenditionConfig(validConfigJson)!;
    return buildTrustedPreparedRenditionConfig(packages, packagesRoot);
  }

  it('is disabled for unset or blank env JSON', () => {
    expect(parseTrustedPreparedRenditionConfig(undefined)).toBeNull();
    expect(parseTrustedPreparedRenditionConfig(null)).toBeNull();
    expect(parseTrustedPreparedRenditionConfig('')).toBeNull();
    expect(parseTrustedPreparedRenditionConfig('   ')).toBeNull();
  });

  it('hashes the exact canonical mediaUrl string', () => {
    expect(mediaUrlSha256(mediaUrl)).toBe(sha);
    expect(mediaUrlSha256(`${mediaUrl} `)).not.toBe(sha);
    expect(sha).toMatch(/^[a-f0-9]{64}$/);
  });

  it('validates a complete operator map and derives a room-scoped relative URL', () => {
    const config = enabledConfig();
    expect(config.routePrefix).toBe(FIXED_PREPARED_RENDITIONS_ROUTE_PREFIX);
    expect(config.packagesRoot).toBe(packagesRoot);
    const hit = lookupTrustedPreparedRendition(config, mediaUrl);
    expect(hit).toEqual({ packageId: 'pkg_opaque_1', version: 3 });
    const playback = derivePreparedPlaybackMediaUrl(roomId, 'pkg_opaque_1', 3);
    expect(playback).toBe(
      `/api/prepared-renditions/${roomId}/pkg_opaque_1/3/index.m3u8`,
    );
    expect(playback).not.toMatch(/^https?:/i);
    expect(playback).not.toContain('token=');
    expect(playback).not.toContain(mediaUrl);
  });

  it('projects optional fields while preserving the full canonical source', () => {
    const config = enabledConfig();
    const source = {
      sourceType: 'url' as const,
      mediaUrl,
      durationMs: 120_000,
      publisherSocketId: 'sock-1',
    };
    const projected = projectAuthorizedRoomSource(source, config, roomId);
    expect(projected).toEqual({
      sourceType: 'url',
      mediaUrl,
      durationMs: 120_000,
      publisherSocketId: 'sock-1',
      playbackMediaUrl: `/api/prepared-renditions/${roomId}/pkg_opaque_1/3/index.m3u8`,
      renditionRevision: 3,
    });
    expect(source).toEqual({
      sourceType: 'url',
      mediaUrl,
      durationMs: 120_000,
      publisherSocketId: 'sock-1',
    });
  });

  it('does not project on map miss, non-url emptiness, or disabled config', () => {
    const config = enabledConfig();
    expect(lookupTrustedPreparedRendition(config, 'https://cdn.example/other.mp4')).toBeNull();
    expect(lookupTrustedPreparedRendition(null, mediaUrl)).toBeNull();
    expect(projectAuthorizedRoomSource({ sourceType: 'none' }, config, roomId)).toEqual({
      sourceType: 'none',
    });
    expect(
      projectAuthorizedRoomSource({ sourceType: 'url', mediaUrl: 'https://cdn.example/other.mp4' }, config, roomId),
    ).toEqual({ sourceType: 'url', mediaUrl: 'https://cdn.example/other.mp4' });
  });

  it('loads from env only when both JSON map and absolute root are valid', () => {
    delete process.env[TRUSTED_PREPARED_RENDITIONS_ENV];
    delete process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
    expect(loadTrustedPreparedRenditionConfigFromEnv(process.env)).toBeNull();

    process.env[TRUSTED_PREPARED_RENDITIONS_ENV] = validConfigJson;
    process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV] = packagesRoot;
    const loaded = loadTrustedPreparedRenditionConfigFromEnv(process.env);
    expect(loaded?.packagesRoot).toBe(realpathSync(packagesRoot));
    expect(loaded?.routePrefix).toBe('/api/prepared-renditions/');
  });

  it('fails closed when only one of map/root is configured', () => {
    process.env[TRUSTED_PREPARED_RENDITIONS_ENV] = validConfigJson;
    delete process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
    expect(() => loadTrustedPreparedRenditionConfigFromEnv(process.env)).toThrow(
      TrustedPreparedRenditionConfigError,
    );
  });

  it('rejects non-absolute or URL package roots', () => {
    expect(() => parseTrustedPreparedRenditionsRoot('relative/path')).toThrow(
      'absolute local path',
    );
    expect(() => parseTrustedPreparedRenditionsRoot('https://evil.example/root')).toThrow(
      'local filesystem path',
    );
  });

  it('bounds segment filenames by trusted segment_count', () => {
    expect(isAllowedPreparedRenditionFileName('index.m3u8', 1)).toBe(true);
    expect(isAllowedPreparedRenditionFileName('init.mp4', 1)).toBe(true);
    expect(isAllowedPreparedRenditionFileName('seg_00000.m4s', 1)).toBe(true);
    expect(isAllowedPreparedRenditionFileName('seg_00001.m4s', 1)).toBe(false);
    expect(isAllowedPreparedRenditionFileName('seg_00001.m4s', 2)).toBe(true);
    expect(isAllowedPreparedRenditionFileName('manifest.json', 2)).toBe(false);
  });

  it.each([
    ['not-json', 'trusted prepared rendition config is not valid JSON'],
    ['[]', 'trusted prepared rendition config must be a JSON object'],
    ['{}', 'config requires byMediaUrlSha256'],
    [
      JSON.stringify({ byMediaUrlSha256: {}, extra: true }),
      'unknown prepared rendition config field',
    ],
    [
      JSON.stringify({
        routePrefix: '/api/prepared-renditions/',
        byMediaUrlSha256: {},
      }),
      'unknown prepared rendition config field',
    ],
    [
      JSON.stringify({
        byMediaUrlSha256: { NOTAHASH: { packageId: 'pkg', version: 1 } },
      }),
      'byMediaUrlSha256 keys must be lowercase 64-char hex SHA-256 digests',
    ],
    [
      JSON.stringify({
        byMediaUrlSha256: {
          [sha]: { packageId: '../escape', version: 1 },
        },
      }),
      'packageId must be an opaque safe path id',
    ],
    [
      JSON.stringify({
        byMediaUrlSha256: {
          [sha]: { packageId: 'pkg', version: 0 },
        },
      }),
      'version must be a positive integer',
    ],
    [
      JSON.stringify({
        byMediaUrlSha256: {
          [sha]: { packageId: 'pkg', version: 1.5 },
        },
      }),
      'version must be a positive integer',
    ],
    [
      JSON.stringify({
        byMediaUrlSha256: {
          [sha]: { packageId: 'pkg', version: 1, playbackMediaUrl: 'https://evil/x' },
        },
      }),
      'may only contain packageId and version',
    ],
  ])('rejects invalid config: %s', (raw, messagePart) => {
    expect(() => parseTrustedPreparedRenditionConfig(raw)).toThrow(TrustedPreparedRenditionConfigError);
    expect(() => parseTrustedPreparedRenditionConfig(raw)).toThrow(messagePart);
  });
});
