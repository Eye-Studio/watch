import type { RoomQueueItem } from '../types/watch';
import { isAutomaticMediaTitle } from './mediaTitle';

export interface SeasonEpisode { mediaUrl: string; title: string }
type ProbeResult = 'available' | 'missing' | 'unknown';

export function parseEpisodeSeason(value: string) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.toLowerCase().endsWith('.werkecdn.me') || url.username || url.password) return null;
    const end = [value.indexOf('?'), value.indexOf('#')].filter((i) => i >= 0).reduce((a, b) => Math.min(a, b), value.length);
    const head = value.slice(0, end);
    const file = head.slice(head.lastIndexOf('/') + 1);
    const match = /^(s)(\d{1,3})(e)(\d{1,3})(_\d{3,4}\.mp4)$/i.exec(file);
    if (!match) return null;
    const selected = Number(match[4]);
    if (selected < 1 || selected > 100) return null;
    return {
      selected,
      season: match[2],
      width: match[4].length,
      episodeUrl: (episode: number) => episode === selected ? value :
        head.slice(0, -file.length) + match[1] + match[2] + match[3] + String(episode).padStart(match[4].length, '0') + match[5] + value.slice(end),
    };
  } catch { return null; }
}

export function classifyEpisodeResponse(response: Pick<Response, 'status' | 'headers'>): ProbeResult {
  if ([404, 410].includes(response.status)) return 'missing';
  if (response.status < 200 || response.status >= 300 || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'video/mp4') return 'unknown';
  const range = response.headers.get('content-range');
  // Content-Range is not CORS-safelisted: absent/unexposed ranges are unknown.
  const match = response.status === 206 ? /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(range || '') : null;
  const length = response.headers.get('content-length');
  const size = response.status === 206 ? (match && Number(match[1]) <= Number(match[2]) && Number(match[2]) < Number(match[3]) ? Number(match[3]) : 0) : Number(length);
  return Number.isFinite(size) && size > 0 ? 'available' : 'unknown';
}

export async function discoverEpisodeSeason(
  mediaUrl: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<SeasonEpisode[] | null> {
  const pattern = parseEpisodeSeason(mediaUrl);
  if (!pattern || signal.aborted) return null;
  const all = new AbortController();
  const abort = () => all.abort();
  signal.addEventListener('abort', abort, { once: true });
  const totalTimer = setTimeout(abort, 12_000);
  const confirmed = new Map<number, string>([[pattern.selected, mediaUrl]]);
  let missingRun = 0;
  async function probe(episode: number): Promise<ProbeResult> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    all.signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, 2_000);
    try {
      if (all.signal.aborted) return 'unknown';
      const options: RequestInit = { method: 'HEAD', mode: 'cors', credentials: 'omit', signal: controller.signal, referrerPolicy: 'no-referrer' };
      let response = await fetcher(pattern!.episodeUrl(episode), options);
      if ([405, 501].includes(response.status)) {
        await response.body?.cancel();
        response = await fetcher(pattern!.episodeUrl(episode), { ...options, method: 'GET', headers: { Range: 'bytes=0-0' } });
      }
      try { return classifyEpisodeResponse(response); }
      finally { await response.body?.cancel(); }
    } catch { return 'unknown'; }
    finally { clearTimeout(timer); all.signal.removeEventListener('abort', stop); }
  }
  try {
    outer: for (let first = 1; first <= 100 && !all.signal.aborted; first += 4) {
      const episodes = Array.from({ length: Math.min(4, 101 - first) }, (_, i) => first + i);
      const results = await Promise.all(episodes.map((episode) => episode === pattern.selected ? Promise.resolve<ProbeResult>('available') : probe(episode)));
      for (let i = 0; i < episodes.length; i++) {
        if (all.signal.aborted) break outer;
        const episode = episodes[i];
        const result = results[i];
        if (result === 'available') confirmed.set(episode, pattern.episodeUrl(episode));
        if (episode <= pattern.selected) missingRun = 0;
        else missingRun = result === 'missing' ? missingRun + 1 : 0;
        if (missingRun >= 2) break outer;
      }
    }
    if (signal.aborted || confirmed.size < 2) return null;
    return [...confirmed].sort(([a], [b]) => a - b).map(([episode, url]) => ({ mediaUrl: url, title: `S${pattern.season} E${String(episode).padStart(pattern.width, '0')}` }));
  } finally { all.abort(); clearTimeout(totalTimer); signal.removeEventListener('abort', abort); }
}

export type SeasonQueueMutation =
  | { event: 'room:queue_add'; payload: { roomId: string; mediaUrl: string; title: string } }
  | { event: 'room:queue_update'; payload: { roomId: string; itemId: string; mediaUrl: string; title: string } }
  | { event: 'room:queue_reorder'; payload: { roomId: string; itemIds: string[] } };

/** Mutates metadata/order only; selected item and transport are server-owned. */
export class SeasonQueueImport {
  private waiting: { mutation: SeasonQueueMutation; originalTitle?: string } | null = null;
  complete = false;
  private episodes: SeasonEpisode[];
  constructor(episodes: SeasonEpisode[]) { this.episodes = episodes; }
  resetWaiting() { this.waiting = null; }
  updateEpisodes(episodes: SeasonEpisode[]) {
    // Metadata changes desired labels only, never the discovered URLs/order or pending ACK.
    const titles = new Map(episodes.map((episode) => [episode.mediaUrl, episode.title]));
    this.episodes = this.episodes.map((episode) => ({ ...episode, title: titles.get(episode.mediaUrl) ?? episode.title }));
    this.complete = false;
  }
  next(roomId: string, queue: RoomQueueItem[]): SeasonQueueMutation | null {
    // Only the outstanding operation's result acknowledges it. An unrelated title update
    // is not an ACK for an ADD and must never make us send that ADD a second time.
    const pending = this.waiting?.mutation;
    if (pending) {
      const acknowledged = pending.event === 'room:queue_add'
        ? queue.some((item) => item.mediaUrl === pending.payload.mediaUrl)
        : pending.event === 'room:queue_update'
          ? (() => {
            const item = queue.find((entry) => entry.id === pending.payload.itemId);
            return !item || item.mediaUrl !== pending.payload.mediaUrl || item.title !== this.waiting?.originalTitle;
          })()
          : (() => {
            const present = new Set(queue.map((item) => item.id));
            const expected = pending.payload.itemIds.filter((id) => present.has(id));
            const requested = new Set(expected);
            const actual = queue.filter((item) => requested.has(item.id));
            return expected.every((id, index) => actual[index]?.id === id);
          })();
      if (!acknowledged) return null;
      this.waiting = null;
    }
    const missing = this.episodes.find((episode) => !queue.some((item) => item.mediaUrl === episode.mediaUrl));
    let mutation: SeasonQueueMutation | null = null;
    if (missing) mutation = { event: 'room:queue_add', payload: { roomId, ...missing } };
    else {
      const rename = this.episodes.find((episode) => {
        const current = queue.find((item) => item.mediaUrl === episode.mediaUrl);
        return current?.title !== episode.title && isAutomaticMediaTitle(current?.title, current?.mediaUrl);
      });
      if (rename) mutation = { event: 'room:queue_update', payload: { roomId, itemId: queue.find((item) => item.mediaUrl === rename.mediaUrl)!.id, ...rename } };
      else {
        const ids = this.episodes.map((episode) => queue.find((item) => item.mediaUrl === episode.mediaUrl)!.id);
        const order = [...ids, ...queue.filter((item) => !ids.includes(item.id)).map((item) => item.id)];
        const seasonIds = new Set(ids);
        const actualSeason = queue.filter((item) => seasonIds.has(item.id));
        if (ids.some((id, index) => actualSeason[index]?.id !== id)) mutation = { event: 'room:queue_reorder', payload: { roomId, itemIds: order } };
      }
    }
    this.waiting = mutation ? { mutation, originalTitle: mutation.event === 'room:queue_update' ? queue.find((item) => item.id === mutation.payload.itemId)?.title : undefined } : null;
    this.complete = !mutation;
    return mutation;
  }
}
