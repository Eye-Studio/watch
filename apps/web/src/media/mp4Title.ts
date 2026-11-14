import { meaningfulMediaMetadataTitle } from './mediaTitle';

const PREFIX_BYTES = 16 * 1024;
export const MAX_MP4_TITLE_MOOV_BYTES = 2 * 1024 * 1024;
const MAX_TOP_LEVEL_HEADERS = 8;

interface Box { start: number; content: number; end: number; type: string }
function boxAt(bytes: Uint8Array, start: number, limit = bytes.length, allowPartial = false): Box | null {
  if (start + 8 > limit) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size = view.getUint32(start), header = 8;
  if (size === 1) {
    if (start + 16 > limit) return null;
    const wide = view.getBigUint64(start + 8);
    if (wide > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(wide); header = 16;
  }
  if (size === 0) size = limit - start;
  if (size < header || !Number.isSafeInteger(start + size) || (!allowPartial && start + size > limit)) return null;
  return { start, content: start + header, end: start + size,
    type: String.fromCharCode(...bytes.subarray(start + 4, start + 8)) };
}

export function findMp4MoovRange(prefix: Uint8Array): { start: number; length: number } | null {
  let offset = 0;
  for (let count = 0; count < MAX_TOP_LEVEL_HEADERS && offset < prefix.length; count++) {
    if (offset + 4 > prefix.length || new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(offset) === 0) return null;
    const box = boxAt(prefix, offset, prefix.length, true);
    if (!box) return null;
    if (box.type === 'moov') return box.end - box.start <= MAX_MP4_TITLE_MOOV_BYTES ? { start: box.start, length: box.end - box.start } : null;
    if (box.end > prefix.length || box.end <= offset) return null;
    offset = box.end;
  }
  return null;
}

function decodeTitle(bytes: Uint8Array): string | null {
  try {
    return meaningfulMediaMetadataTitle(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; }
}

/** Read movie-level iTunes/QuickTime name atoms, never track handler labels. */
export function parseMp4Title(bytes: Uint8Array): string | null {
  if (bytes.length > MAX_MP4_TITLE_MOOV_BYTES) return null;
  function walk(start: number, end: number, path: string[], depth: number): string | null {
    if (depth > 8) return null;
    for (let offset = start; offset < end;) {
      const box = boxAt(bytes, offset, end);
      if (!box) return null;
      if (box.type === '©nam') {
        if (path.at(-1) === 'ilst') {
          for (let child = box.content; child < box.end;) {
            const data = boxAt(bytes, child, box.end);
            if (!data) break;
            if (data.type === 'data' && data.content + 8 <= data.end) {
              const kind = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(data.content) & 0xffffff;
              if (kind === 1 || kind === 0) {
                const title = decodeTitle(bytes.subarray(data.content + 8, data.end));
                if (title) return title;
              }
            }
            child = data.end;
          }
        } else if (path.at(-1) === 'udta' && box.content + 4 <= box.end) {
          const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(box.content);
          if (length > 0 && box.content + 4 + length <= box.end) {
            const title = decodeTitle(bytes.subarray(box.content + 4, box.content + 4 + length));
            if (title) return title;
          }
        }
      }
      if (['moov', 'udta', 'meta', 'ilst'].includes(box.type)) {
        const content = box.content + (box.type === 'meta' ? 4 : 0);
        if (content <= box.end) {
          const title = walk(content, box.end, [...path, box.type], depth + 1);
          if (title) return title;
        }
      }
      offset = box.end;
    }
    return null;
  }
  return walk(0, bytes.length, [], 0);
}

interface RangeRead { bytes: Uint8Array; fileLength: number | null }

async function readRange(url: string, start: number, length: number, signal: AbortSignal, fetcher: typeof fetch): Promise<RangeRead | null> {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 1 ||
      !Number.isSafeInteger(start + length)) return null;
  const response = await fetcher(url, { headers: { Range: `bytes=${start}-${start + length - 1}` },
    credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', signal });
  const range = response.headers.get('content-range');
  const match = range && /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(range.trim());
  const declared = response.headers.get('content-length');
  const first = match ? Number(match[1]) : null;
  const last = match ? Number(match[2]) : null;
  const total = match ? Number(match[3]) : null;
  if (response.status !== 206 || (range && (!match || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
      !Number.isSafeInteger(total) || first !== start || last! < first! || last! >= start + length || last! >= total!)) ||
      (declared && (!Number.isSafeInteger(Number(declared)) || Number(declared) < 1 || Number(declared) > length)) || !response.body) {
    await response.body?.cancel(); return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let count = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > length) return null;
      chunks.push(value);
    }
    if (declared && count !== Number(declared)) return null;
    if (first !== null && last !== null && count !== last - first + 1) return null;
    const bytes = new Uint8Array(count);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return { bytes, fileLength: total };
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

async function readFileLength(url: string, signal: AbortSignal, fetcher: typeof fetch): Promise<number | null> {
  const response = await fetcher(url, { method: 'HEAD', credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', signal });
  try {
    const length = Number(response.headers.get('content-length'));
    return response.status === 200 && Number.isSafeInteger(length) && length > 0 ? length : null;
  } finally { await response.body?.cancel(); }
}

/** Follow top-level box headers, jumping over mdat instead of scanning video payload. */
async function locateMoovRange(url: string, prefix: RangeRead, signal: AbortSignal, fetcher: typeof fetch): Promise<{ start: number; length: number } | null> {
  let offset = 0;
  let fileLength = prefix.fileLength;
  for (let count = 0; count < MAX_TOP_LEVEL_HEADERS; count++) {
    if (signal.aborted || !Number.isSafeInteger(offset) || offset < 0) return null;
    let bytes = prefix.bytes;
    let start = offset;
    const prefixSize = offset + 8 <= prefix.bytes.length
      ? new DataView(prefix.bytes.buffer, prefix.bytes.byteOffset, prefix.bytes.byteLength).getUint32(offset) : null;
    if (offset + 8 > prefix.bytes.length || (prefixSize === 1 && offset + 16 > prefix.bytes.length)) {
      fileLength ??= await readFileLength(url, signal, fetcher);
      if (fileLength === null || offset + 8 > fileLength) return null;
      const header = await readRange(url, offset, Math.min(16, fileLength - offset), signal, fetcher);
      if (!header) return null;
      if (header.fileLength !== null && header.fileLength !== fileLength) return null;
      bytes = header.bytes;
      start = 0;
    }
    // size=0 extends to EOF and cannot establish a next top-level header.
    if (start + 4 > bytes.length || new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(start) === 0) return null;
    const box = boxAt(bytes, start, bytes.length, true);
    if (!box) return null;
    const length = box.end - box.start;
    const end = offset + length;
    if (!Number.isSafeInteger(end) || end <= offset || (fileLength !== null && end > fileLength)) return null;
    if (box.type === 'moov') return length <= MAX_MP4_TITLE_MOOV_BYTES ? { start: offset, length } : null;
    offset = end;
  }
  return null;
}

/** Explicit opens only: bounded optional metadata lookup cannot delay or fail playback. */
export async function probeMp4Title(url: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.pathname.toLowerCase().endsWith('.mp4') || signal.aborted) return null;
  } catch { return null; }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 6_000);
  try {
    const prefix = await readRange(url, 0, PREFIX_BYTES, controller.signal, fetcher);
    if (!prefix || signal.aborted) return null;
    const moov = await locateMoovRange(url, prefix, controller.signal, fetcher);
    if (!moov || moov.length < 8) return null;
    const bytes = moov.start + moov.length <= prefix.bytes.length ? prefix.bytes.subarray(moov.start, moov.start + moov.length) :
      (await readRange(url, moov.start, moov.length, controller.signal, fetcher))?.bytes;
    if (!bytes || bytes.length !== moov.length || signal.aborted) return null;
    // A hidden Content-Range cannot establish its offset; verify the requested moov box itself.
    if (boxAt(bytes, 0)?.type !== 'moov') return null;
    return parseMp4Title(bytes);
  } catch { return null; }
  finally { controller.abort(); clearTimeout(timer); signal.removeEventListener('abort', abort); }
}
