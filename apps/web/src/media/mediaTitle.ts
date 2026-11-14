export interface MediaTitleSource { title?: string | null; mediaUrl?: string | null }

const mediaExtension = /\.(?:mp4|m4v|mkv|webm|mov|avi|ts|m2ts|m3u8?|mpd|xspf|ogv)$/i;
const episodeCode = /(?:^|[._\s/-])(s\d{1,3}\s*e\d{1,3})(?=$|[._\s/-])/i;
const onlyEpisodeCode = /^s\d{1,3}[\s._-]*e\d{1,3}$/i;
const genericFolders = /^(?:pub|public|video|videos|movies?|series|seasons?|stream|streams|media|files?|uploads?|download|hls|mp4|s|\d{3,4}p?)$/i;

function clean(value: string): string { return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500); }
function decode(value: string): string { try { return decodeURIComponent(value); } catch { return value; } }
function urlParts(value?: string | null) {
  if (!value) return [];
  try {
    const url = new URL(value);
    if (!['http:', 'https:', 'file:'].includes(url.protocol)) return [];
    const path = url.pathname.split('/').filter(Boolean);
    if (!path.length && url.protocol === 'file:' && url.hostname) path.push(url.hostname);
    return path.map(decode);
  } catch { return value.split(/[?#]/, 1)[0].split('/').filter(Boolean).map(decode); }
}

/** Generated labels/URLs may be enriched; supplied movie/episode names remain authoritative. */
export function isAutomaticMediaTitle(title?: string | null, mediaUrl?: string | null): boolean {
  const value = clean(title || '');
  if (!value || onlyEpisodeCode.test(value)) return true;
  if (/^[a-z][\w+.-]*:\/\//i.test(value)) return true;
  return value === mediaUrl;
}

function readable(value: string): string {
  return clean(value.replace(mediaExtension, '')
    .replace(/[-_](?:nf|amzn|dsnp|atvp|hmax)\d*$/i, '')
    .replace(/\b(?:\d{3,4}p|\d{3,4}x\d{3,4}|web[-_. ]?dl|web[-_. ]?rip|blu[-_. ]?ray|b[dr]rip|[hx][ ._-]?26[45]|hevc|aac|ac3|dts)\b/gi, '')
    .replace(/[._]+/g, ' ').replace(/\s*-\s*$/g, ''));
}
function usable(value: string): boolean {
  const compact = value.replace(/[\s-]/g, '');
  return Boolean(value) && !genericFolders.test(value) && !/^[a-f\d]{16,}$/i.test(compact) &&
    !(!/\s/.test(value) && /^[A-Za-z\d_-]{28,}$/.test(value)) && /\p{L}/u.test(value);
}

function labelCase(value: string): string {
  return value.replace(/(^|[\s-])(\p{L})/gu, (_all, separator: string, letter: string) => separator + letter.toLocaleUpperCase());
}

/** Embedded tags are optional candidates, not authority merely because they are non-empty. */
export function meaningfulMediaMetadataTitle(value?: string | null): string | null {
  const title = (value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title || title.length > 500 || onlyEpisodeCode.test(title) ||
      /^[a-z][\w+.-]*:\/\//i.test(title) || /^(?:data|blob|content|file):/i.test(title) || /^www\./i.test(title) ||
      /^(?:unknown(?: title)?|untitled(?: video)?|video|no title|без названия|видео(?: без названия)?)$/i.test(title)) return null;
  return title;
}

export function mediaDisplayTitle(source: MediaTitleSource, fallback = 'Видео'): string {
  const provided = clean(source.title || '');
  if (provided && !isAutomaticMediaTitle(provided, source.mediaUrl)) return provided;
  const parts = urlParts(source.mediaUrl);
  const file = parts.at(-1) || '';
  const code = (provided.match(episodeCode)?.[1] || file.match(episodeCode)?.[1])?.replace(/\s+/g, '').toUpperCase();
  const filenameTitle = readable(file);
  if (code && /^(?:s\d{1,3}\s*e\d{1,3})(?:\s*[-_]?\s*\d{3,4})?$/i.test(filenameTitle)) {
    const parent = readable(parts.at(-2) || '').replace(/\s+(?:19|20)\d{2}$/, '');
    return usable(parent) ? `${labelCase(parent)} · ${code}` : code;
  }
  if (usable(filenameTitle)) return labelCase(filenameTitle);
  if (code) return code;
  return fallback;
}

/** A title extracted from the current file must never replace an explicit shared title. */
export function shouldPublishMediaTitle(current: MediaTitleSource, metadataTitle: string): boolean {
  const candidate = meaningfulMediaMetadataTitle(metadataTitle);
  return Boolean(candidate) && isAutomaticMediaTitle(current.title, current.mediaUrl) && candidate !== clean(current.title || '');
}
