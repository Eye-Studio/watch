import { describe, expect, it } from 'vitest';
import {
  effectiveUrlMediaUrl,
  isSamePreparedUrlSource,
  playbackMediaCacheEpoch,
  preparedPlaybackDescriptorsEqual,
  resolvePreparedPlaybackDescriptor,
  resolveSameOriginRootRelativePlaybackUrl,
  type PreparedPlaybackDescriptor,
} from '../src/media/preparedPlayback';

const ORIGIN = 'https://watch.net.ru';
const CANONICAL = 'https://cdn.example/movie.mp4';
const PREPARED_PATH = '/protected/prepared/pkg_opaque_1/3/index.m3u8';

const validDescriptor = (): PreparedPlaybackDescriptor => ({
  canonicalMediaUrl: CANONICAL,
  playbackMediaUrl: PREPARED_PATH,
  renditionRevision: 3,
  effectivePlaybackUrl: `${ORIGIN}${PREPARED_PATH}`,
});

describe('prepared playback descriptor validation', () => {
  it('accepts a safe root-relative same-origin prepared package', () => {
    const resolved = resolvePreparedPlaybackDescriptor({
      mediaUrl: CANONICAL,
      playbackMediaUrl: PREPARED_PATH,
      renditionRevision: 3,
    }, ORIGIN);
    expect(resolved).toEqual(validDescriptor());
    expect(effectiveUrlMediaUrl(CANONICAL, resolved)).toBe(`${ORIGIN}${PREPARED_PATH}`);
    // Canonical identity is never rewritten by playback selection.
    expect(resolved?.canonicalMediaUrl).toBe(CANONICAL);
  });

  it('keeps canonical URL when legacy servers omit prepared fields', () => {
    expect(resolvePreparedPlaybackDescriptor({ mediaUrl: CANONICAL }, ORIGIN)).toBeNull();
    expect(effectiveUrlMediaUrl(CANONICAL, null)).toBe(CANONICAL);
  });

  it('does not use a descriptor from the previous canonical source', () => {
    const next = 'https://cdn.example/next.mp4';
    expect(effectiveUrlMediaUrl(next, validDescriptor())).toBe(next);
  });

  it('rejects ambiguous / open-redirect playbackMediaUrl forms', () => {
    const badPaths = [
      'https://evil.example/x.m3u8',
      '//evil.example/x.m3u8',
      '/\\evil.example/x',
      '/protected/prepared/../admin',
      '/protected/prepared//pkg/1/index.m3u8',
      '/protected/prepared/pkg/1/index.m3u8?next=https://evil.example',
      '/protected/prepared/pkg/1/index.m3u8#frag',
      ' protected/prepared/pkg/1/index.m3u8',
      '/protected/prepared/pkg/1/index.m3u8 ',
      '',
      'relative/path.m3u8',
    ];
    for (const playbackMediaUrl of badPaths) {
      expect(
        resolveSameOriginRootRelativePlaybackUrl(playbackMediaUrl, ORIGIN),
        playbackMediaUrl,
      ).toBeNull();
      expect(resolvePreparedPlaybackDescriptor({
        mediaUrl: CANONICAL,
        playbackMediaUrl,
        renditionRevision: 3,
      }, ORIGIN)).toBeNull();
    }
  });

  it('rejects incomplete or invalid renditionRevision even with a valid path', () => {
    for (const renditionRevision of [undefined, null, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3' as unknown as number]) {
      expect(resolvePreparedPlaybackDescriptor({
        mediaUrl: CANONICAL,
        playbackMediaUrl: PREPARED_PATH,
        renditionRevision: renditionRevision as number | null | undefined,
      }, ORIGIN)).toBeNull();
    }
    // Revision alone without a path is incomplete.
    expect(resolvePreparedPlaybackDescriptor({
      mediaUrl: CANONICAL,
      renditionRevision: 3,
    }, ORIGIN)).toBeNull();
  });

  it('requires canonical mediaUrl identity for a prepared descriptor', () => {
    expect(resolvePreparedPlaybackDescriptor({
      playbackMediaUrl: PREPARED_PATH,
      renditionRevision: 3,
    }, ORIGIN)).toBeNull();
  });
});

describe('prepared playback identity and cache epochs', () => {
  it('treats same URL with a changed revision as a new cache epoch', () => {
    const path = '/protected/prepared/pkg_opaque_1/3/index.m3u8';
    const absolute = `${ORIGIN}${path}`;
    const epochA = playbackMediaCacheEpoch('room-1', absolute, 3);
    const epochB = playbackMediaCacheEpoch('room-1', absolute, 4);
    expect(epochA).not.toBe(epochB);
    expect(epochA).toBe(`room-1\u0000${absolute}\u00003`);
  });

  it('does not remount when the same prepared snapshot repeats', () => {
    const prepared = validDescriptor();
    expect(isSamePreparedUrlSource(CANONICAL, prepared, {
      mediaUrl: CANONICAL,
      playbackMediaUrl: PREPARED_PATH,
      renditionRevision: 3,
    }, ORIGIN)).toBe(true);
    expect(preparedPlaybackDescriptorsEqual(prepared, resolvePreparedPlaybackDescriptor({
      mediaUrl: CANONICAL,
      playbackMediaUrl: PREPARED_PATH,
      renditionRevision: 3,
    }, ORIGIN))).toBe(true);
  });

  it('invalidates identity when revision changes or prepared fields disappear', () => {
    const prepared = validDescriptor();
    expect(isSamePreparedUrlSource(CANONICAL, prepared, {
      mediaUrl: CANONICAL,
      playbackMediaUrl: PREPARED_PATH,
      renditionRevision: 4,
    }, ORIGIN)).toBe(false);
    // Legacy absent / cleared projection must not carry the prior descriptor.
    expect(isSamePreparedUrlSource(CANONICAL, prepared, {
      mediaUrl: CANONICAL,
    }, ORIGIN)).toBe(false);
    expect(resolvePreparedPlaybackDescriptor({ mediaUrl: CANONICAL }, ORIGIN)).toBeNull();
  });

  it('clears stale descriptor when canonical source identity changes', () => {
    const prepared = validDescriptor();
    const nextUrl = 'https://cdn.example/other.mp4';
    expect(isSamePreparedUrlSource(CANONICAL, prepared, {
      mediaUrl: nextUrl,
      playbackMediaUrl: PREPARED_PATH,
      renditionRevision: 3,
    }, ORIGIN)).toBe(false);
    const next = resolvePreparedPlaybackDescriptor({
      mediaUrl: nextUrl,
      playbackMediaUrl: '/protected/prepared/pkg_other/1/index.m3u8',
      renditionRevision: 1,
    }, ORIGIN);
    expect(next?.canonicalMediaUrl).toBe(nextUrl);
    expect(preparedPlaybackDescriptorsEqual(prepared, next)).toBe(false);
    // Effective playback selection never mutates the caller-held canonical URL.
    expect(CANONICAL).toBe('https://cdn.example/movie.mp4');
    expect(effectiveUrlMediaUrl(nextUrl, next)).not.toBe(CANONICAL);
  });
});
