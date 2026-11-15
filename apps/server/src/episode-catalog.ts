import type { RoomQueueItem } from './cinema-room.service';

export interface EpisodeIdentity { name: string; year: number; season: number; episode: number }
export interface QueueTitlePatch { id: string; mediaUrl: string; originalTitle?: string; title: string }
const normalize = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Only a provider's explicit series/year/episode path is catalog evidence. Never arbitrary URLs. */
export function episodeIdentity(item: RoomQueueItem): EpisodeIdentity | null {
  if (item.sourceType !== 'url' || !item.mediaUrl) return null;
  try {
    const url = new URL(item.mediaUrl);
    if (!['https:', 'http:'].includes(url.protocol) || !/^[a-z0-9-]+\.werkecdn\.me$/i.test(url.hostname) || url.username || url.password || url.port) return null;
    const parts = url.pathname.split('/').map(decodeURIComponent);
    const file = parts.at(-1)!;
    const folder = parts.at(-2)!;
    const series = /^([a-z0-9][a-z0-9._-]*)\.((?:19|20)\d{2})(?:-[a-z0-9]+)*$/i.exec(folder);
    const episode = /^s(\d{1,2})e(\d{1,3})(?:[_-][a-z0-9.-]+)?\.(?:mp4|mkv|m3u8)$/i.exec(file);
    if (!series || !episode || +episode[1] < 1 || +episode[2] < 1) return null;
    const title = item.title?.trim() ?? '';
    const generic = !title || title === item.mediaUrl || title === file || title === file.replace(/\.[^.]+$/, '') || title === folder || /^s\d{1,2}[\s._-]*e\d{1,3}$/i.test(title) || normalize(title) === normalize(series[1] + `S${episode[1]}E${episode[2]}`);
    if (!generic) return null; // Includes all explicit Lampa/user titles, Russian or otherwise.
    return { name: series[1].replace(/[._-]+/g, ' '), year: +series[2], season: +episode[1], episode: +episode[2] };
  } catch { return null; }
}

interface Entity {
  id: string;
  claims?: Record<string, Array<{ rank?: string; mainsnak?: { datavalue?: { value?: any } }; qualifiers?: Record<string, Array<{ datavalue?: { value?: any } }>> }>>;
  sitelinks?: Record<string, { title?: string }>;
}
const claims = (entity: Entity, property: string) => (entity.claims?.[property] ?? []).filter((claim) => claim.rank !== 'deprecated');
const values = (entity: Entity, property: string) => claims(entity, property).map((claim) => claim.mainsnak?.datavalue?.value);
const hasType = (entity: Entity, id: string) => values(entity, 'P31').some((value) => value?.id === id);

function htmlText(value: string): string {
  return value.replace(/<[^>]*>/g, '').replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_all, code: string) => {
    const number = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : '';
  }).replace(/&(amp|quot|apos|lt|gt|nbsp|shy);/g, (_all, name: string) => ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', shy: '' })[name]!)
    .replace(/[\u00ad\u200b-\u200f]/g, '').replace(/\s+/g, ' ').trim();
}

/** Read only the actual episode table, its season-number column and Russian title cell. */
export function parseRussianEpisodeTable(html: string): Map<number, string> | null {
  const tables = [...html.matchAll(/<table\b[^>]*class=["'][^"']*\bwikiepisodetable\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/gi)];
  const combined = new Map<number, string>();
  let matchedTables = 0;
  for (const table of tables) {
    const rows = [...table[1].matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)];
    const header = rows.find((row) => !/\bvevent\b/.test(row[1]) && /scope=["']col["']/.test(row[2]));
    if (!header) return null;
    const headings = [...header[2].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((cell) => htmlText(cell[1]).toLowerCase());
    const episodeColumn = headings.findIndex((text) => /в\s*сезоне/.test(text));
    const titleColumn = headings.findIndex((text) => /^название/.test(text));
    if (episodeColumn < 0 || titleColumn < 0) return null;
    const catalog = new Map<number, string>();
    let valid = true;
    for (const row of rows.filter((entry) => /\bvevent\b/.test(entry[1]))) {
      const cells = [...row[2].matchAll(/<(?:td|th)\b([^>]*)>([\s\S]*?)<\/(?:td|th)>/gi)];
      if (cells.length !== headings.length || cells.some((cell) => /(?:rowspan|colspan)=["'](?:[2-9]|\d{2,})/.test(cell[1]))) { valid = false; break; }
      const numberText = htmlText(cells[episodeColumn][2]);
      const number = /^\d{1,3}$/.test(numberText) ? Number(numberText) : 0;
      const titleCell = cells[titleColumn][2];
      const russian = [...titleCell.matchAll(/<i\b[^>]*>([\s\S]*?)<\/i>/gi)].map((match) => htmlText(match[1])).filter((text) => /[А-Яа-яЁё]/.test(text) || /^[0-9][0-9 ()+.-]*$/.test(text));
      if (russian.length !== 1 || number < 1 || number > 500 || catalog.has(number) || russian[0].length > 240 || /[\u0000-\u001f]/.test(russian[0])) { valid = false; break; }
      catalog.set(number, russian[0]);
    }
    if (!valid || !catalog.size) return null;
    for (const [number, title] of catalog) {
      if (combined.has(number)) return null;
      combined.set(number, title);
    }
    matchedTables++;
  }
  return matchedTables && [...combined.keys()].sort((a, b) => a - b).every((number, index) => number === index + 1) ? combined : null;
}

/** Anonymous primary Wikimedia APIs only. Unknown/ambiguous identities leave playback untouched. */
export class EpisodeCatalog {
  private cache = new Map<string, { until: number; value: Map<number, string> | null }>();
  private inflight = new Map<string, Promise<Map<number, string> | null>>();
  private blockedUntil = 0;
  constructor(private readonly env: NodeJS.ProcessEnv = process.env, private readonly request: typeof fetch = fetch) {}
  get enabled() { return this.env.WIKIMEDIA_METADATA?.toLowerCase() !== 'false'; }
  private async json(host: 'www.wikidata.org' | 'ru.wikipedia.org', params: Record<string, string>, deadline = Date.now() + 15_000) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('catalog deadline');
    const url = new URL(`https://${host}/w/api.php`);
    for (const [key, value] of Object.entries({ ...params, format: 'json', maxlag: '5' })) url.searchParams.set(key, value);
    const response = await this.request(url, { signal: AbortSignal.timeout(Math.min(3500, remaining)), redirect: 'error', headers: { 'User-Agent': 'WatchEpisodeMetadata/1.0 (https://watch.net.ru)', Accept: 'application/json' } });
    if (!response.ok || !response.body) throw new Error('catalog unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.byteLength;
        if (size > 1_500_000) { await reader.cancel(); throw new Error('catalog response too large'); }
        chunks.push(result.value);
      }
    } finally { reader.releaseLock(); }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value.error) throw new Error('catalog unavailable');
    return value;
  }
  private async lookup(identity: EpisodeIdentity, deadline: number): Promise<Map<number, string> | null> {
    const json = (host: 'www.wikidata.org' | 'ru.wikipedia.org', params: Record<string, string>) => this.json(host, params, deadline);
    const candidates = new Set<string>();
    let continuation: number | undefined;
    for (let page = 0; page < 3; page++) {
      const search = await json('www.wikidata.org', { action: 'wbsearchentities', search: identity.name, language: 'en', limit: '10', type: 'item', ...(continuation === undefined ? {} : { continue: String(continuation) }) });
      if (!Array.isArray(search.search) || search.search.length > 10) return null;
      for (const entry of search.search) if (typeof entry.id === 'string' && /^Q[1-9]\d*$/.test(entry.id)) candidates.add(entry.id);
      const next = search['search-continue'];
      if (next === undefined) { continuation = undefined; break; }
      if (!Number.isSafeInteger(next) || next < 0 || (continuation !== undefined && next <= continuation)) return null;
      continuation = next;
    }
    if (continuation !== undefined) return null; // Never resolve a truncated candidate set.
    const ids = [...candidates];
    if (!ids.length) return null;
    const response = await json('www.wikidata.org', { action: 'wbgetentities', ids: ids.join('|'), props: 'claims' });
    const matches = (Object.values(response.entities ?? {}) as Entity[]).filter((entity) => {
      const years = new Set(values(entity, 'P580').filter((value) => value?.precision >= 9).map((value) => /^\+(\d{4})-/.exec(value?.time ?? '')?.[1]));
      return hasType(entity, 'Q5398426') && years.size === 1 && years.has(String(identity.year)) && values(entity, 'P1476').some((value) => value?.language === 'en' && normalize(value.text ?? '') === normalize(identity.name));
    });
    if (matches.length !== 1) return null;
    const series = matches[0];
    const seasons = claims(series, 'P527').filter((claim) => claim.qualifiers?.P1545?.some((q) => q.datavalue?.value === String(identity.season))).map((claim) => claim.mainsnak?.datavalue?.value?.id).filter((id) => /^Q[1-9]\d*$/.test(id ?? ''));
    if (seasons.length !== 1) return null;
    const seasonResponse = await json('www.wikidata.org', { action: 'wbgetentities', ids: seasons[0], props: 'claims|sitelinks' });
    const season = seasonResponse.entities?.[seasons[0]] as Entity | undefined;
    if (!season || !hasType(season, 'Q3464665') || !claims(season, 'P179').some((claim) => claim.mainsnak?.datavalue?.value?.id === series.id && claim.qualifiers?.P1545?.some((q) => q.datavalue?.value === String(identity.season)))) return null;
    const title = season.sitelinks?.ruwiki?.title;
    if (!title || title.length > 240) return null;
    const page = await json('ru.wikipedia.org', { action: 'parse', page: title, prop: 'text|properties', formatversion: '2' });
    if (page.parse?.title !== title || typeof page.parse?.text !== 'string') return null;
    // Bind the rendered article to the same season entity, not only its human-readable title.
    if (page.parse.properties?.wikibase_item !== season.id) return null;
    return parseRussianEpisodeTable(page.parse.text);
  }
  private season(identity: EpisodeIdentity, deadline: number): Promise<Map<number, string> | null> {
    const key = `${normalize(identity.name)}:${identity.year}:${identity.season}`;
    const cached = this.cache.get(key);
    if (cached && cached.until > Date.now()) return Promise.resolve(cached.value);
    const pending = this.inflight.get(key);
    if (pending) return pending;
    if (Date.now() < this.blockedUntil || this.inflight.size >= 4) return Promise.resolve(null);
    const task = (async () => {
      let value: Map<number, string> | null = null;
      let ttl = 15 * 60_000;
      try { value = await this.lookup(identity, deadline); if (value) ttl = 24 * 60 * 60_000; }
      catch { this.blockedUntil = Date.now() + 60_000; ttl = 60_000; }
      this.cache.delete(key);
      this.cache.set(key, { until: Date.now() + ttl, value });
      while (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value!);
      return value;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }
  async titles(queue: RoomQueueItem[]): Promise<QueueTitlePatch[]> {
    if (!this.enabled) return [];
    const patches: QueueTitlePatch[] = [];
    const deadline = Date.now() + 15_000;
    for (const item of queue.slice(0, 100)) {
      if (Date.now() >= deadline) break;
      const identity = episodeIdentity(item);
      if (!identity) continue;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const season = await Promise.race([
        this.season(identity, deadline),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())); }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      const title = season?.get(identity.episode);
      if (title && title !== item.title) patches.push({ id: item.id, mediaUrl: item.mediaUrl!, originalTitle: item.title, title });
    }
    return patches;
  }
}

/** Compare JS-serialized snapshots: never cjson-reencode unrelated room arrays/fields. */
export const QUEUE_TITLES_CAS_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {0, ''} end
if raw ~= ARGV[1] then return {2, raw} end
redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
return {1, ARGV[2]}
`;
