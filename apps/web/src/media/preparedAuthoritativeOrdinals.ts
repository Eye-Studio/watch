import { getConfiguredPreparedOriginRangePlaylist, isPreparedOriginPackageSegment } from './preparedOriginRange';

/** Bind only the immutable prepared VOD's authenticated origin playlist order, never peer-provided order. */
export function readPreparedOriginOrdinals(text: string, playlistUrl: string): Map<string, number> | null {
  if (playlistUrl !== getConfiguredPreparedOriginRangePlaylist()) return null;
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U' || lines.at(-1) !== '#EXT-X-ENDLIST') return null;
  if (lines.some(line => line.startsWith('#EXT-X-STREAM-INF:') || line.startsWith('#EXT-X-BYTERANGE:'))) return null;

  const ordinals = new Map<string, number>();
  let next = 0;
  let hasSequence = false;
  let expectsSegment = false;
  for (const line of lines.slice(1, -1)) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const raw = line.slice('#EXT-X-MEDIA-SEQUENCE:'.length);
      if (hasSequence || ordinals.size || expectsSegment || !/^[0-9]+$/.test(raw)) return null;
      next = Number(raw);
      if (!Number.isSafeInteger(next)) return null;
      hasSequence = true;
    } else if (line.startsWith('#EXTINF:')) {
      if (expectsSegment) return null;
      expectsSegment = true;
    } else if (!line.startsWith('#')) {
      if (!expectsSegment || !Number.isSafeInteger(next) || ordinals.size >= 8192) return null;
      let url: string;
      try { url = new URL(line, playlistUrl).href; } catch { return null; }
      if (!isPreparedOriginPackageSegment(url) || ordinals.has(url)) return null;
      ordinals.set(url, next++);
      expectsSegment = false;
    }
  }
  return !expectsSegment && ordinals.size > 0 ? ordinals : null;
}
