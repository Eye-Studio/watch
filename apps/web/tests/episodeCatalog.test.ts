import { describe, it, expect, vi } from 'vitest';
import { EpisodeCatalog, episodeIdentity, parseRussianEpisodeTable } from '../src/media/episodeCatalog';
import type { RoomQueueItem } from '../src/types/watch';
const url = 'https://nl03.werkecdn.me/s/token/greys.anatomy.2005-nf19/s14e07_720.mp4';
const item = (patch: Partial<RoomQueueItem> = {}): RoomQueueItem => ({ id: 'seven', sourceType: 'url', mediaUrl: url, title: 's14e07_720.mp4', addedAt: 1, ...patch });
const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const claim = (value: unknown, qualifiers?: object) => ({ mainsnak: { datavalue: { value } }, ...(qualifiers ? { qualifiers } : {}) });
const ordinal = { P1545: [{ datavalue: { value: '14' } }] };
const series = { id: 'Q100', claims: { P31: [claim({ id: 'Q5398426' })], P1476: [claim({ language: 'en', text: "Grey's Anatomy" })], P580: [claim({ time: '+2005-03-27T00:00:00Z', precision: 11 })], P527: [claim({ id: 'Q200' }, ordinal)] } };
const season = { id: 'Q200', claims: { P31: [claim({ id: 'Q3464665' })], P179: [claim({ id: 'Q100' }, ordinal)] }, sitelinks: { ruwiki: { title: 'Test season' } } };
function table(rows = [1, 2, 3, 4, 5, 6, 7]) {
  return `<table class="wikitable wikiepisodetable"><tr><th scope="col">№ общий</th><th scope="col">№ в се&shy;зоне</th><th scope="col">Название</th></tr>${rows.map((number) => `<tr class="vevent"><th>${number + 100}</th><td>${number}</td><td>«English ${number}»<br>«<i>Русское название ${number}</i>»</td></tr>`).join('')}</table>`.replace('&shy;', '\u00ad');
}
function responses(overrides: { series?: object; season?: object; html?: string; page?: object; search?: object } = {}) {
  return [{ search: [{ id: 'Q100' }] , ...overrides.search }, { entities: { Q100: overrides.series ?? series } }, { entities: { Q200: overrides.season ?? season } }, { parse: { title: 'Test season', properties: { wikibase_item: 'Q200' }, text: overrides.html ?? table(), ...overrides.page } }];
}
function fetchResponses(data = responses()) {
  const fetcher = vi.fn();
  for (const value of data) fetcher.mockResolvedValueOnce(reply(value));
  return fetcher;
}

describe('anonymous Wikimedia episode names', () => {
  it('recognizes provider series/year/episode only and preserves explicit titles', () => {
    expect(episodeIdentity(item({ title: 'S14 E07' }))).not.toBeNull();
    expect(episodeIdentity(item({ title: 'Greys Anatomy · S14E07' }))).not.toBeNull();
    expect(episodeIdentity(item())).toEqual({ name: 'greys anatomy', year: 2005, season: 14, episode: 7 });
    for (const patch of [{ mediaUrl: url.replace('werkecdn.me', 'werkecdn.me.evil.test') }, { mediaUrl: url.replace('https://', 'https://user:secret@') }, { mediaUrl: url.replace('2005', 'unknown') }, { title: 'Личный Иисус' }, { title: 'My chosen title' }]) expect(episodeIdentity(item(patch))).toBeNull();
  });
  it('uses no credential and resolves only exact original name, year, season backlink and article identity', async () => {
    const fetcher = fetchResponses();
    const catalog = new EpisodeCatalog(fetcher);
    const [first, second] = await Promise.all([catalog.titles([item()]), catalog.titles([item()])]);
    expect(first).toEqual([{ id: 'seven', mediaUrl: url, originalTitle: 's14e07_720.mp4', title: 'Русское название 7' }]);
    expect(second).toEqual(first);
    expect(await catalog.titles([item()])).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.every(([uri, options]) => ['www.wikidata.org', 'ru.wikipedia.org'].includes(new URL(uri).hostname) && !options.headers.Authorization && options.credentials === 'omit' && options.referrerPolicy === 'no-referrer' && new URL(uri).searchParams.get('origin') === '*')).toBe(true);
  });
  it('rejects ambiguous candidates, wrong original title/year and season ordinal/backlink/article mismatch', async () => {
    const cases = [
      responses({ search: { 'search-continue': 5 } }),
      [responses()[0], { entities: { Q100: series, Q101: { ...series, id: 'Q101' } } }],
      responses({ series: { ...series, claims: { ...series.claims, P580: [claim({ time: '+2006-01-01T00:00:00Z', precision: 11 })] } } }),
      responses({ series: { ...series, claims: { ...series.claims, P1476: [claim({ language: 'en', text: 'Other Show' })] } } }),
      responses({ series: { ...series, claims: { ...series.claims, P527: [claim({ id: 'Q200' }, { P1545: [{ datavalue: { value: '15' } }] })] } } }),
      responses({ season: { ...season, claims: { ...season.claims, P179: [claim({ id: 'Q999' }, ordinal)] } } }),
      responses({ page: { properties: { wikibase_item: 'Q999' } } }),
    ];
    for (const data of cases) expect(await new EpisodeCatalog(fetchResponses(data)).titles([item()])).toEqual([]);
  });
  it('paginates bounded complete searches and deduplicates IDs without relaxing identity checks', async () => {
    const base = responses();
    const fetcher = fetchResponses([{ search: [{ id: 'Q100' }], 'search-continue': 10 }, { search: [{ id: 'Q100' }] }, ...base.slice(1)]);
    expect((await new EpisodeCatalog(fetcher).titles([item()]))[0]?.title).toBe('Русское название 7');
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('continue')).toBe('10');
    expect(new URL(fetcher.mock.calls[2][0]).searchParams.get('ids')).toBe('Q100');
    const truncated = fetchResponses([10, 20, 30].map((next) => ({ search: [{ id: 'Q100' }], 'search-continue': next })));
    expect(await new EpisodeCatalog(truncated).titles([item()])).toEqual([]);
    expect(truncated).toHaveBeenCalledTimes(3);
    const ambiguous = fetchResponses([{ search: [{ id: 'Q100' }], 'search-continue': 10 }, { search: [{ id: 'Q101' }] }, { entities: { Q100: series, Q101: { ...series, id: 'Q101' } } }]);
    expect(await new EpisodeCatalog(ambiguous).titles([item()])).toEqual([]);
  });
  it('enforces the job deadline even when a shared upstream request stalls', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(() => new Promise<Response>(() => {}));
      const catalog = new EpisodeCatalog(fetcher);
      const first = catalog.titles([item()]);
      await vi.advanceTimersByTimeAsync(10_000);
      const later = catalog.titles([item()]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await first).toEqual([]);
      expect(fetcher).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await later).toEqual([]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('network failure backs off across series and oversized response is rejected', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    const catalog = new EpisodeCatalog(fetcher);
    expect(await catalog.titles([item(), item({ mediaUrl: url.replace('greys.anatomy', 'another.series') })])).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await new EpisodeCatalog(vi.fn().mockResolvedValue(new Response(' '.repeat(1_500_001)))).titles([item()])).toEqual([]);
  });
});

describe('Russian episode table parsing', () => {
  it('uses season column rather than overall index and decodes actual title text only', () => {
    const parsed = parseRussianEpisodeTable(table().replace('Русское название 7', 'Личный &amp; Иисус'));
    expect(parsed?.size).toBe(7);
    expect(parsed?.get(7)).toBe('Личный & Иисус');
    expect(parsed?.has(107)).toBe(false);
    expect(parseRussianEpisodeTable(table([1]).replace('Русское название 1', '1-800-799-7233'))?.get(1)).toBe('1-800-799-7233');
  });
  it('merges multipart season tables before requiring a dense unique episode sequence', () => {
    expect(parseRussianEpisodeTable(table([1, 2]) + table([3, 4]))?.size).toBe(4);
    expect(parseRussianEpisodeTable(table([1, 2]) + table([4, 5]))).toBeNull();
    expect(parseRussianEpisodeTable(table([1, 2]) + table([2, 3]))).toBeNull();
  });
  it('rejects duplicate numbers, missing numbers, missing Russian names and ambiguous tables', () => {
    for (const html of [table([1, 1]), table([1, 3]), table().replace('<i>Русское название 7</i>', '<i>English</i>'), table() + table()]) expect(parseRussianEpisodeTable(html)).toBeNull();
  });
});

