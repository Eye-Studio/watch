import { describe, expect, it } from 'vitest';
import { classifyEpisodeResponse, discoverEpisodeSeason, parseEpisodeSeason, SeasonQueueImport } from '../src/media/episodeSeason';
import type { RoomQueueItem } from '../src/types/watch';

const selected = 'https://nl03.werkecdn.me/s/example-signature/show/s14e07_720.mp4?signature=Test%2fKeep#part';
const video = () => new Response(null, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '350000000' } });

describe('provider episode season discovery', () => {
  it('preserves signed prefix query, quality, case and exact selected URL', () => {
    const pattern = parseEpisodeSeason(selected)!;
    expect(pattern.episodeUrl(7)).toBe(selected);
    expect(pattern.episodeUrl(8)).toBe(selected.replace('e07_', 'e08_'));
    expect(parseEpisodeSeason(selected.replace('werkecdn.me', 'untrusted.test'))).toBeNull();
    expect(parseEpisodeSeason(selected.replace('s14e07', 's14e00'))).toBeNull();
    expect(parseEpisodeSeason(selected.replace('_720.mp4', '_720.m3u8'))).toBeNull();
  });

  it('requires readable positive video metadata and treats unreadable ranges as unknown', () => {
    expect(classifyEpisodeResponse(video())).toBe('available');
    expect(classifyEpisodeResponse(new Response(null, { status: 404 }))).toBe('missing');
    expect(classifyEpisodeResponse(new Response(null, { status: 503 }))).toBe('unknown');
    expect(classifyEpisodeResponse(new Response(null, { status: 200, headers: { 'Content-Type': 'text/html', 'Content-Length': '123' } }))).toBe('unknown');
    expect(classifyEpisodeResponse(new Response(null, { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '1' } }))).toBe('unknown');
    expect(classifyEpisodeResponse(new Response(null, { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-0/123' } }))).toBe('available');
  });

  it('discovers confirmed season in bounded parallel HEAD requests while preserving episode seven', async () => {
    let active = 0, maximum = 0;
    const methods: unknown[] = [];
    const fetcher = (async (url: string | URL | Request, options?: RequestInit) => {
      active++; maximum = Math.max(maximum, active); methods.push(options?.method);
      expect(options?.credentials).toBe('omit');
      await Promise.resolve(); active--;
      const episode = Number(String(url).match(/e(\d+)_/)![1]);
      return episode <= 24 ? video() : new Response(null, { status: 404 });
    }) as typeof fetch;
    const result = await discoverEpisodeSeason(selected, new AbortController().signal, fetcher);
    expect(result).toHaveLength(24);
    expect(result?.[6].mediaUrl).toBe(selected);
    expect(maximum).toBeLessThanOrEqual(4);
    expect(new Set(methods)).toEqual(new Set(['HEAD']));
    expect(methods.length).toBeLessThanOrEqual(28);
  });

  it('CORS rejection is unknown, not evidence of a season boundary', async () => {
    const seen: number[] = [];
    const fetcher = (async (url: string | URL | Request) => {
      const episode = Number(String(url).match(/e(\d+)_/)![1]); seen.push(episode);
      if (episode === 8 || episode === 9) throw new TypeError('Failed to fetch');
      return episode <= 10 ? video() : new Response(null, { status: 404 });
    }) as typeof fetch;
    const result = await discoverEpisodeSeason(selected, new AbortController().signal, fetcher);
    expect(seen).toContain(10);
    expect(result?.some((episode) => episode.mediaUrl.includes('e10_'))).toBe(true);
    expect(result?.some((episode) => episode.mediaUrl.includes('e08_'))).toBe(false);
  });

  it('abort cancels in-flight work and publishes no partial queue', async () => {
    const controller = new AbortController(); let aborted = 0;
    const fetcher = ((_url: unknown, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => { aborted++; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    })) as typeof fetch;
    const pending = discoverEpisodeSeason(selected, controller.signal, fetcher);
    controller.abort();
    expect(await pending).toBeNull();
    expect(aborted).toBe(4);
  });
});

describe('canonical season queue import', () => {
  const item = (id: string, mediaUrl: string, title: string): RoomQueueItem => ({ id, sourceType: 'url', mediaUrl, title, addedAt: 0 });
  it('serializes adds/title/order and never changes selected item or playback', () => {
    const pattern = parseEpisodeSeason(selected)!;
    const episodes = Array.from({ length: 8 }, (_, index) => ({ mediaUrl: pattern.episodeUrl(index + 1), title: `Episode ${index + 1}` }));
    const importer = new SeasonQueueImport(episodes);
    let queue = [item('selected-seven', selected, 'Original title')];
    const playback = { currentQueueItemId: 'selected-seven', positionMs: 123_000, paused: false };
    const events: string[] = [];
    for (let count = 0; count < 30; count++) {
      const mutation = importer.next('room', queue);
      if (!mutation) break;
      expect(importer.next('room', queue)).toBeNull(); events.push(mutation.event);
      if (mutation.event === 'room:queue_add') queue = [...queue, item(`id-${count}`, mutation.payload.mediaUrl, mutation.payload.title)];
      else if (mutation.event === 'room:queue_update') queue = queue.map((entry) => entry.id === mutation.payload.itemId ? { ...entry, title: mutation.payload.title } : entry);
      else queue = mutation.payload.itemIds.map((id) => queue.find((entry) => entry.id === id)!);
    }
    expect(queue.map((entry) => entry.mediaUrl)).toEqual(episodes.map((entry) => entry.mediaUrl));
    expect(queue[6].id).toBe('selected-seven');
    expect(playback).toEqual({ currentQueueItemId: 'selected-seven', positionMs: 123_000, paused: false });
    expect(events.every((event) => ['room:queue_add', 'room:queue_update', 'room:queue_reorder'].includes(event))).toBe(true);
  });
  it('fresh reconnect snapshot can retry a lost mutation without duplicating acknowledged items', () => {
    const importer = new SeasonQueueImport([{ mediaUrl: selected, title: 'seven' }]);
    expect(importer.next('room', [])?.event).toBe('room:queue_add');
    expect(importer.next('room', [])).toBeNull();
    importer.resetWaiting();
    expect(importer.next('room', [])?.event).toBe('room:queue_add');
    expect(importer.next('room', [item('seven', selected, 'seven')])).toBeNull();
  });
  it('does not resend a pending add when enrichment changes unrelated titles', () => {
    const first = selected.replace('e07_', 'e01_');
    const second = selected.replace('e07_', 'e02_');
    const importer = new SeasonQueueImport([{ mediaUrl: first, title: 'S14 E01' }, { mediaUrl: second, title: 'S14 E02' }]);
    const initial = [item('seven', selected, 'S14 E07')];
    expect(importer.next('room', initial)).toMatchObject({ event: 'room:queue_add', payload: { mediaUrl: first } });
    for (let revision = 0; revision < 20; revision++) {
      expect(importer.next('room', [item('seven', selected, `Real metadata ${revision}`)])).toBeNull();
      expect(importer.complete).toBe(false);
    }
    const acknowledged = [...initial, item('one', first, 'Real first episode title')];
    expect(importer.next('room', acknowledged)).toMatchObject({ event: 'room:queue_add', payload: { mediaUrl: second } });
    const completeQueue = [...acknowledged, item('two', second, 'Real second episode title')];
    const reorder = importer.next('room', completeQueue);
    expect(reorder).toBeNull(); // The imported episodes already have their relative order.
    expect(importer.next('room', completeQueue.map((entry) => ({ ...entry, title: `New ${entry.title}` })))).toBeNull();
    expect(importer.complete).toBe(true);
  });
  it('waits for the exact rename result despite unrelated queue changes', () => {
    const importer = new SeasonQueueImport([{ mediaUrl: selected, title: 'Episode seven' }]);
    const initial = [item('seven', selected, 'S14 E07')];
    expect(importer.next('room', initial)?.event).toBe('room:queue_update');
    expect(importer.next('room', [...initial, item('other', 'https://example.test/other.mp4', 'Other metadata')])).toBeNull();
    expect(importer.next('room', [item('seven', selected, 'Episode seven')])).toBeNull();
    expect(importer.complete).toBe(true);
  });

  it('accepts later catalog names on the same importer without releasing a pending add', () => {
    const first = selected.replace('e07_', 'e01_');
    const second = selected.replace('e07_', 'e02_');
    const importer = new SeasonQueueImport([{ mediaUrl: first, title: 'S14 E01' }, { mediaUrl: second, title: 'S14 E02' }]);
    const initial = [item('one', first, 'My explicit title')];
    expect(importer.next('room', initial)).toMatchObject({ event: 'room:queue_add', payload: { mediaUrl: second, title: 'S14 E02' } });
    importer.updateEpisodes([{ mediaUrl: first, title: 'Каталог один' }, { mediaUrl: second, title: 'Каталог два' }]);
    expect(importer.next('room', initial)).toBeNull();
    const acked = [...initial, item('two', second, 'S14 E02')];
    expect(importer.next('room', acked)).toMatchObject({ event: 'room:queue_update', payload: { itemId: 'two', mediaUrl: second, title: 'Каталог два' } });
    expect(importer.next('room', [initial[0], item('two', second, 'Каталог два')])).toBeNull();
    expect(importer.complete).toBe(true);
    expect(initial[0].title).toBe('My explicit title');
  });

  it('accepts a user title override instead of waiting for or overwriting its pending rename', () => {
    const importer = new SeasonQueueImport([{ mediaUrl: selected, title: 'Catalog name' }]);
    expect(importer.next('room', [item('seven', selected, 'S14 E07')])?.event).toBe('room:queue_update');
    expect(importer.next('room', [item('seven', selected, 'My explicit replacement')])).toBeNull();
    expect(importer.complete).toBe(true);
  });
  it('acknowledges relative surviving order despite unrelated new items and removed entries', () => {
    const first = selected.replace('e07_', 'e01_');
    const second = selected.replace('e07_', 'e02_');
    const importer = new SeasonQueueImport([{ mediaUrl: first, title: 'One' }, { mediaUrl: second, title: 'Two' }]);
    expect(importer.next('room', [item('two', second, 'Two'), item('one', first, 'One'), item('removed', 'https://example.test/removed', 'Removed')])?.event).toBe('room:queue_reorder');
    expect(importer.next('room', [item('two', second, 'Updated Two'), item('one', first, 'Updated One')])).toBeNull();
    expect(importer.next('room', [item('new', 'https://example.test/new', 'New'), item('one', first, 'One'), item('two', second, 'Two')])).toBeNull();
    expect(importer.complete).toBe(true);
  });

});
