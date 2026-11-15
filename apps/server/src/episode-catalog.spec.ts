import { EpisodeCatalog, episodeIdentity, parseRussianEpisodeTable, QUEUE_TITLES_CAS_LUA } from './episode-catalog';
import { CinemaRoomService, RoomQueueItem } from './cinema-room.service';
import { SignalingGateway } from './signaling.gateway';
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
  const fetcher = jest.fn();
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
    const catalog = new EpisodeCatalog({}, fetcher);
    const [first, second] = await Promise.all([catalog.titles([item()]), catalog.titles([item()])]);
    expect(first).toEqual([{ id: 'seven', mediaUrl: url, originalTitle: 's14e07_720.mp4', title: 'Русское название 7' }]);
    expect(second).toEqual(first);
    expect(await catalog.titles([item()])).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.every(([uri, options]) => ['www.wikidata.org', 'ru.wikipedia.org'].includes(new URL(uri).hostname) && !options.headers.Authorization)).toBe(true);
  });
  it('opt-out never makes a network request', async () => {
    const fetcher = jest.fn();
    expect(await new EpisodeCatalog({ WIKIMEDIA_METADATA: 'false' }, fetcher).titles([item()])).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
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
    for (const data of cases) expect(await new EpisodeCatalog({}, fetchResponses(data)).titles([item()])).toEqual([]);
  });
  it('paginates bounded complete searches and deduplicates IDs without relaxing identity checks', async () => {
    const base = responses();
    const fetcher = fetchResponses([{ search: [{ id: 'Q100' }], 'search-continue': 10 }, { search: [{ id: 'Q100' }] }, ...base.slice(1)]);
    expect((await new EpisodeCatalog({}, fetcher).titles([item()]))[0]?.title).toBe('Русское название 7');
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('continue')).toBe('10');
    expect(new URL(fetcher.mock.calls[2][0]).searchParams.get('ids')).toBe('Q100');
    const truncated = fetchResponses([10, 20, 30].map((next) => ({ search: [{ id: 'Q100' }], 'search-continue': next })));
    expect(await new EpisodeCatalog({}, truncated).titles([item()])).toEqual([]);
    expect(truncated).toHaveBeenCalledTimes(3);
    const ambiguous = fetchResponses([{ search: [{ id: 'Q100' }], 'search-continue': 10 }, { search: [{ id: 'Q101' }] }, { entities: { Q100: series, Q101: { ...series, id: 'Q101' } } }]);
    expect(await new EpisodeCatalog({}, ambiguous).titles([item()])).toEqual([]);
  });
  it('enforces the job deadline even when a shared upstream request stalls', async () => {
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn(() => new Promise<Response>(() => {}));
      const catalog = new EpisodeCatalog({}, fetcher);
      const first = catalog.titles([item()]);
      await jest.advanceTimersByTimeAsync(10_000);
      const later = catalog.titles([item()]);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(await first).toEqual([]);
      expect(fetcher).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await later).toEqual([]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });
  it('network failure backs off across series and oversized response is rejected', async () => {
    const fetcher = jest.fn().mockRejectedValue(new Error('offline'));
    const catalog = new EpisodeCatalog({}, fetcher);
    expect(await catalog.titles([item(), item({ mediaUrl: url.replace('greys.anatomy', 'another.series') })])).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await new EpisodeCatalog({}, jest.fn().mockResolvedValue(new Response(' '.repeat(1_500_001)))).titles([item()])).toEqual([]);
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

describe('atomic title-only enrichment', () => {
  const room = () => ({ roomId: 'qa', updatedAt: 5, source: { sourceType: 'url', mediaUrl: url }, playback: { positionMs: 77000, paused: false, anchorPositionMs: 5000, anchorStartedAtMs: 11, updatedAt: 12 }, queue: [item()], currentQueueItemId: 'seven', members: [], unknown: [] });
  const patch = { id: 'seven', mediaUrl: url, originalTitle: 's14e07_720.mp4', title: 'Русское название' };
  it('changes title alone, preserving selected source, playback anchors, timestamps and unknown fields', async () => {
    const before = room();
    const client = { get: jest.fn(async () => JSON.stringify(before)), eval: jest.fn(async (_: string, args: { arguments: string[] }) => [1, args.arguments[1]]) };
    const service = new CinemaRoomService({ getClient: () => client } as never, {} as never);
    const after = await service.enrichQueueTitles('qa', [patch]);
    expect(after).toEqual({ ...before, queue: [{ ...item(), title: patch.title }] });
    expect(client.eval.mock.calls[0][0]).toBe(QUEUE_TITLES_CAS_LUA);
  });
  it('stale URL, title or id is ignored with no storage write', async () => {
    for (const changed of [{ ...patch, mediaUrl: url + '?changed' }, { ...patch, originalTitle: 'Old' }, { ...patch, id: 'removed' }]) {
      const client = { get: jest.fn(async () => JSON.stringify(room())), eval: jest.fn() };
      const service = new CinemaRoomService({ getClient: () => client } as never, {} as never);
      expect(await service.enrichQueueTitles('qa', [changed])).toBeNull();
      expect(client.eval).not.toHaveBeenCalled();
    }
  });
  it('CAS retry respects a user edit that happened while metadata was fetched', async () => {
    const fresh = room(); fresh.queue[0].title = 'Мое название';
    const client = { get: jest.fn(async () => JSON.stringify(room())), eval: jest.fn(async () => [2, JSON.stringify(fresh)]) };
    const service = new CinemaRoomService({ getClient: () => client } as never, {} as never);
    expect(await service.enrichQueueTitles('qa', [patch])).toBeNull();
    expect(client.eval).toHaveBeenCalledTimes(1);
  });
});

describe('queue metadata event delivery', () => {
  it('broadcasts actual enrichment to peers without playback state events', async () => {
    const gateway = Object.create(SignalingGateway.prototype) as any;
    const emit = jest.fn();
    const room = { roomId: 'qa', source: { sourceType: 'url', mediaUrl: url }, playback: { positionMs: 9, paused: false }, queue: [item()], currentQueueItemId: 'seven' };
    gateway.episodeCatalog = { enabled: true, titles: jest.fn(async () => [{ id: 'seven', mediaUrl: url, title: 'Название' }]) };
    gateway.cinemaRooms = { enrichQueueTitles: jest.fn(async () => ({ ...room, queue: [item({ title: 'Название' })] })) };
    gateway.server = { to: jest.fn(() => ({ emit })) };
    gateway.publicRoom = (value: unknown) => value;
    gateway.emitRoomsChanged = jest.fn();
    await gateway.enrichEpisodeTitles(room);
    expect(emit.mock.calls.map(([name]) => name)).toEqual(['room:queue_changed']);
    expect(emit.mock.calls[0][1]).toMatchObject({ reason: 'titles-enriched', playback: room.playback, source: room.source, currentQueueItemId: room.currentQueueItemId });
    expect(gateway.emitRoomsChanged).toHaveBeenCalledWith('queue-titles-enriched', 'qa');
    gateway.cinemaRooms.enrichQueueTitles.mockResolvedValue(null);
    emit.mockClear(); gateway.emitRoomsChanged.mockClear();
    await gateway.enrichEpisodeTitles(room);
    expect(emit).not.toHaveBeenCalled();
    expect(gateway.emitRoomsChanged).not.toHaveBeenCalled();
  });
});
