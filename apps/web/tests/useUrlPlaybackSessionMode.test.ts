import { describe, expect, it } from 'vitest';
import {
  isPreparedUrlPlaybackSource,
  resolvePeerModeForUrlPlaybackSession,
  urlPlaybackPeerModeEffectKey,
} from '../src/hooks/useUrlPlayback';

const preparedUrl = 'https://watch.example/protected/prepared/pkg/3/index.m3u8';
const ordinaryUrl = 'https://cdn.example/movie/master.m3u8';

describe('prepared URL playback session mode latch', () => {
  it('detects exact prepared source identity only', () => {
    expect(isPreparedUrlPlaybackSource(preparedUrl, preparedUrl)).toBe(true);
    expect(isPreparedUrlPlaybackSource(ordinaryUrl, preparedUrl)).toBe(false);
    expect(isPreparedUrlPlaybackSource(preparedUrl, null)).toBe(false);
    expect(isPreparedUrlPlaybackSource(null, preparedUrl)).toBe(false);
  });

  it('keeps a stable effect key across derived peer/seed flips for the same prepared source', () => {
    expect(urlPlaybackPeerModeEffectKey({ prepared: true, hlsPeerMode: undefined })).toBe('prepared');
    expect(urlPlaybackPeerModeEffectKey({ prepared: true, hlsPeerMode: 'peer' })).toBe('prepared');
    expect(urlPlaybackPeerModeEffectKey({ prepared: true, hlsPeerMode: 'seed' })).toBe('prepared');
  });

  it('preserves live peer-mode remount keys for non-prepared sources', () => {
    expect(urlPlaybackPeerModeEffectKey({ prepared: false, hlsPeerMode: undefined })).toBe('off');
    expect(urlPlaybackPeerModeEffectKey({ prepared: false, hlsPeerMode: 'peer' })).toBe('peer');
    expect(urlPlaybackPeerModeEffectKey({ prepared: false, hlsPeerMode: 'seed' })).toBe('seed');
  });

  it('latches prepared session mode and defaults to peer when transport exists before role settles', () => {
    expect(resolvePeerModeForUrlPlaybackSession({
      prepared: true,
      hlsPeerMode: 'seed',
      hasPeerTransport: true,
    })).toBe('seed');
    expect(resolvePeerModeForUrlPlaybackSession({
      prepared: true,
      hlsPeerMode: 'peer',
      hasPeerTransport: true,
    })).toBe('peer');
    expect(resolvePeerModeForUrlPlaybackSession({
      prepared: true,
      hlsPeerMode: undefined,
      hasPeerTransport: true,
    })).toBe('peer');
    expect(resolvePeerModeForUrlPlaybackSession({
      prepared: true,
      hlsPeerMode: undefined,
      hasPeerTransport: false,
    })).toBeUndefined();
  });

  it('passes through live mode for non-prepared sessions', () => {
    expect(resolvePeerModeForUrlPlaybackSession({
      prepared: false,
      hlsPeerMode: undefined,
      hasPeerTransport: true,
    })).toBeUndefined();
    expect(resolvePeerModeForUrlPlaybackSession({
      prepared: false,
      hlsPeerMode: 'seed',
      hasPeerTransport: true,
    })).toBe('seed');
  });

  it('still invalidates when prepared identity changes while mode stays peer', () => {
    const sameMode = 'peer' as const;
    const before = {
      source: ordinaryUrl,
      key: urlPlaybackPeerModeEffectKey({
        prepared: isPreparedUrlPlaybackSource(ordinaryUrl, preparedUrl),
        hlsPeerMode: sameMode,
      }),
    };
    const after = {
      source: preparedUrl,
      key: urlPlaybackPeerModeEffectKey({
        prepared: isPreparedUrlPlaybackSource(preparedUrl, preparedUrl),
        hlsPeerMode: sameMode,
      }),
    };
    expect(before.key).toBe('peer');
    expect(after.key).toBe('prepared');
    expect(before.source).not.toBe(after.source);
  });
});
