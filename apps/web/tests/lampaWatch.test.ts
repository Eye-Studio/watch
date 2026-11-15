import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../public/lampa-watch.js', import.meta.url), 'utf8');
function fixture(enabled: boolean, playlist: object[]) {
  const calls: unknown[][] = [];
  const settings: unknown[] = [];
  const Lampa = {
    Android: { openPlayer(...args: unknown[]) { calls.push(args); } },
    Storage: { field: () => enabled },
    SettingsApi: { addComponent() {}, addParam(value: unknown) { settings.push(value); } },
    PlayerPlaylist: { get: () => playlist },
  };
  runInNewContext(source, { window: { Lampa } });
  return { Lampa, calls, settings };
}
describe('Lampa Watch title carrier', () => {
  it('does not alter native handover unless explicitly enabled', () => {
    const { Lampa, calls } = fixture(false, []);
    const data = { title: 'Личный Иисус', timeline: { time: 120 } };
    Lampa.Android.openPlayer('https://example.test/s14e10.mp4', data);
    expect(calls[0][1]).toBe(data);
  });
  it('preserves Russian names of every episode and native result/resume fields', () => {
    const url = 'https://example.test/s14e10.mp4';
    const { Lampa, calls } = fixture(true, [
      { url, title: 'Личный Иисус' },
      { url: 'https://example.test/s14e11.mp4', title: '(Не бойся) жнеца' },
    ]);
    const data = { title: 'Личный Иисус', timeline: { time: 120 }, headers: { Referer: 'https://example.test' } };
    Lampa.Android.openPlayer(url, data);
    const forwarded = calls[0][1] as typeof data;
    const payload = JSON.parse(forwarded.title.slice('watch-playlist:v1:'.length));
    expect(payload.selected).toBe(url);
    expect(payload.items.map((item: { title: string }) => item.title)).toEqual(['Личный Иисус', '(Не бойся) жнеца']);
    expect(forwarded.timeline).toBe(data.timeline);
    expect(forwarded.headers).toBe(data.headers);
    expect(data.title).toBe('Личный Иисус');
  });
  it('deduplicates URLs and never carries unsupported schemes', () => {
    const url = 'https://example.test/1.mp4';
    const { Lampa, calls } = fixture(true, [{ url }, { url }, { url: 'javascript:alert(1)' }]);
    Lampa.Android.openPlayer(url, { title: 'Серия' });
    expect(JSON.parse((calls[0][1] as { title: string }).title.slice(18)).items).toHaveLength(1);
  });
  it('uses the current Lampa playlist when the supplied list is empty', () => {
    const url = 'https://example.test/1.mp4';
    const { Lampa, calls } = fixture(true, [{ url, title: 'Первая' }, { url: 'https://example.test/2.mp4', title: 'Вторая' }]);
    Lampa.Android.openPlayer(url, { title: 'Первая', playlist: [] });
    expect(JSON.parse((calls[0][1] as { title: string }).title.slice(18)).items.map((item: { title: string }) => item.title)).toEqual(['Первая', 'Вторая']);
  });
  it('does not wrap or register settings twice when the plugin is reloaded', () => {
    const url = 'https://example.test/1.mp4';
    const { Lampa, calls, settings } = fixture(true, [{ url, title: 'Личный Иисус' }]);
    runInNewContext(source, { window: { Lampa } });
    Lampa.Android.openPlayer(url, { title: 'Личный Иисус' });
    expect(settings).toHaveLength(1);
    expect(JSON.parse((calls[0][1] as { title: string }).title.slice(18)).title).toBe('Личный Иисус');
  });
});
