import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../public/lampa-watch.js', import.meta.url), 'utf8');

describe('retired Lampa bridge compatibility endpoint', () => {
  it('disables only its old flag without touching player handover or settings', () => {
    const writes: unknown[][] = [];
    const Lampa = {
      Storage: { set(...args: unknown[]) { writes.push(args); } },
      get Android(): never { throw new Error('Player API must remain untouched'); },
      get SettingsApi(): never { throw new Error('Settings must not be registered'); },
    };
    expect(() => runInNewContext(source, { window: { Lampa } })).not.toThrow();
    expect(writes).toEqual([['watch_playlist_bridge', false]]);
  });

  it('leaves the original openPlayer function and title intact', () => {
    const calls: unknown[][] = [];
    const original = (...args: unknown[]) => { calls.push(args); };
    const Lampa = { Android: { openPlayer: original }, Storage: { set() {} } };
    runInNewContext(source, { window: { Lampa } });
    const data = { title: 'Личный Иисус', playlist: [{ title: '(Не бойся) жнеца' }] };
    Lampa.Android.openPlayer('https://example.test/s14e10.mp4', data);
    expect(Lampa.Android.openPlayer).toBe(original);
    expect(calls).toEqual([['https://example.test/s14e10.mp4', data]]);
    expect(data.title).toBe('Личный Иисус');
  });

  it('is harmless when Lampa or writable storage is unavailable', () => {
    for (const window of [{}, { Lampa: {} }, { Lampa: { Storage: {} } },
      { Lampa: { Storage: { set() { throw new Error('Storage unavailable'); } } } }]) {
      expect(() => runInNewContext(source, { window })).not.toThrow();
    }
  });
});
