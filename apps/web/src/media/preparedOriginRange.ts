import { p2pLog } from './p2pDebug';

/**
 * Scratch-ready prepared HLS origin Range path: sequential verified 64KiB slices
 * for same-origin `/api/prepared-renditions/.../seg_NNNNN.m4s` siblings of the
 * authenticated PreparedPlaybackDescriptor playlist. Ordinary HTTP remains the
 * recovery path after one unsupported failure (+ 30s package cooldown).
 */

export const PREPARED_ORIGIN_RANGE_SIZE = 64 * 1024;
export const PREPARED_ORIGIN_RANGE_MAX_BYTES = 512 * 1024;
export const PREPARED_ORIGIN_RANGE_COOLDOWN_MS = 30_000;

const PLAYLIST_PATH_RE =
  /^\/api\/prepared-renditions\/([A-Za-z0-9_-]{8})\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})\/([1-9][0-9]{0,15})\/index\.m3u8$/;
const SEGMENT_FILE_RE = /^seg_\d{5}\.m4s$/;

let configuredPlaylistUrl: string | null = null;
let configuredPackageDir: string | null = null;
let bindingAbort = new AbortController();
const packageCooldownUntil = new Map<string, number>();

/** At most one qualified 64KiB Range GET in flight across the page. */
let preparedOriginRangeGate: Promise<unknown> = Promise.resolve();

export class PreparedOriginRangeAuthError extends Error {
  readonly status: number;
  constructor(status: number, message = 'Prepared origin range auth denied') {
    super(message);
    this.name = 'PreparedOriginRangeAuthError';
    this.status = status;
  }
}

export class PreparedOriginRangeUnsupportedError extends Error {
  constructor(message = 'Prepared origin range unsupported') {
    super(message);
    this.name = 'PreparedOriginRangeUnsupportedError';
  }
}

export function isPreparedOriginAuthorizationStatus(status: number): boolean {
  // Protected API deliberately returns 404 for a stale member/package binding.
  return status === 401 || status === 403 || status === 404;
}

export function isPreparedOriginRangeAuthError(error: unknown): error is PreparedOriginRangeAuthError {
  return error instanceof PreparedOriginRangeAuthError
    || (error instanceof Error && error.name === 'PreparedOriginRangeAuthError');
}

export function isPreparedOriginRangeUnsupportedError(
  error: unknown,
): error is PreparedOriginRangeUnsupportedError {
  return error instanceof PreparedOriginRangeUnsupportedError
    || (error instanceof Error && error.name === 'PreparedOriginRangeUnsupportedError');
}

export function isPreparedOriginRangeAbortError(error: unknown): boolean {
  return (error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError');
}

const isStrongEtag = (value: string | null): value is string =>
  !!value && /^"[!#-~\x80-\xff]*"$/.test(value);

function packageDirFromPlaylistHref(href: string): string | null {
  try {
    const parsed = new URL(href);
    const match = PLAYLIST_PATH_RE.exec(parsed.pathname);
    if (!match || !Number.isSafeInteger(Number(match[3]))) return null;
    return `${parsed.origin}${parsed.pathname.slice(0, -'index.m3u8'.length)}`;
  } catch {
    return null;
  }
}

function validateConfiguredPlaylistUrl(url: string | null): string | null {
  if (url == null || url === '') return null;
  const locationLike = globalThis.location;
  if (!locationLike?.origin) return null;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== locationLike.origin) return null;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    const match = PLAYLIST_PATH_RE.exec(parsed.pathname);
    if (!match || !Number.isSafeInteger(Number(match[3]))) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Bind (or clear) the exact prepared index.m3u8 URL; resets prior binding. */
export function configurePreparedOriginRangePlaylist(playlistUrl: string | null): void {
  const next = validateConfiguredPlaylistUrl(playlistUrl);
  if (next === configuredPlaylistUrl) return;
  bindingAbort.abort();
  bindingAbort = new AbortController();
  configuredPlaylistUrl = next;
  configuredPackageDir = next ? packageDirFromPlaylistHref(next) : null;
}

export function getConfiguredPreparedOriginRangePlaylist(): string | null {
  return configuredPlaylistUrl;
}

function packageKeyForUrl(url: string): string | null {
  try {
    const parsed = new URL(url, globalThis.location?.href);
    const match = PLAYLIST_PATH_RE.exec(
      parsed.pathname.replace(/\/[^/]+$/, '/index.m3u8'),
    );
    if (!match) {
      // Segment path: /api/prepared-renditions/room/pkg/ver/seg_00000.m4s
      const parts = parsed.pathname.split('/');
      if (parts.length < 6) return null;
      const file = parts[parts.length - 1] ?? '';
      if (!SEGMENT_FILE_RE.test(file)) return null;
      return `${parsed.origin}${parsed.pathname.slice(0, -(file.length))}`;
    }
    return `${parsed.origin}${parsed.pathname.slice(0, -'index.m3u8'.length)}`;
  } catch {
    return null;
  }
}

export function notePreparedOriginRangeUnsupported(url: string, nowMs = Date.now()): void {
  const key = packageKeyForUrl(url) ?? configuredPackageDir;
  if (!key) return;
  packageCooldownUntil.set(key, nowMs + PREPARED_ORIGIN_RANGE_COOLDOWN_MS);
  if (packageCooldownUntil.size > 32) packageCooldownUntil.delete(packageCooldownUntil.keys().next().value!);
}

export function isPreparedOriginRangeCoolingDown(url: string, nowMs = Date.now()): boolean {
  const key = packageKeyForUrl(url) ?? configuredPackageDir;
  if (!key) return false;
  const until = packageCooldownUntil.get(key);
  if (until == null) return false;
  if (until <= nowMs) {
    packageCooldownUntil.delete(key);
    return false;
  }
  return true;
}

/** Test helper: clear page-lane + cooldown + playlist binding. */
export function resetPreparedOriginRangeStateForTests(): void {
  configurePreparedOriginRangePlaylist(null);
  packageCooldownUntil.clear();
  preparedOriginRangeGate = Promise.resolve();
}

/**
 * Full ordinary fMP4 media segment sibling of the configured immutable index.m3u8.
 * Rejects init/manifests, existing byte ranges, external/arbitrary URLs, and cooldown.
 */
export function isPreparedOriginPackageSegment(
  url: string,
  rangeStart?: number,
  rangeEnd?: number,
  options: { isInitializationSegment?: boolean } = {},
): boolean {
  if (options.isInitializationSegment) return false;
  const start = rangeStart ?? 0;
  if (rangeEnd != null && rangeEnd > start) return false;
  if (!configuredPlaylistUrl || !configuredPackageDir) return false;

  const locationLike = globalThis.location;
  if (!locationLike?.origin) return false;
  try {
    const parsed = new URL(url, locationLike.href);
    if (parsed.origin !== locationLike.origin) return false;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    const file = parsed.pathname.slice(parsed.pathname.lastIndexOf('/') + 1);
    if (!SEGMENT_FILE_RE.test(file)) return false;
    const dir = `${parsed.origin}${parsed.pathname.slice(0, -file.length)}`;
    return dir === configuredPackageDir;
  } catch {
    return false;
  }
}

export function isQualifiedPreparedOriginRangeUrl(
  url: string,
  rangeStart?: number,
  rangeEnd?: number,
  options: { isInitializationSegment?: boolean } = {},
): boolean {
  return isPreparedOriginPackageSegment(url, rangeStart, rangeEnd, options)
    && !isPreparedOriginRangeCoolingDown(url);
}

function runExclusivePreparedOriginRange<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
  const next = preparedOriginRangeGate.then(async () => {
    if (signal.aborted) throw new DOMException('Prepared origin range aborted', 'AbortError');
    return task();
  });
  preparedOriginRangeGate = next.then(() => undefined, () => undefined);
  return next;
}

async function readExactPreparedOriginRangeBody(
  response: Response,
  expected: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (!response.body) throw new PreparedOriginRangeUnsupportedError('Missing prepared origin range body');
  const reader = response.body.getReader();
  const output = new Uint8Array(expected);
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      if (signal.aborted) throw new DOMException('Prepared origin range aborted', 'AbortError');
      const chunk = await reader.read();
      if (signal.aborted) throw new DOMException('Prepared origin range aborted', 'AbortError');
      if (chunk.done) break;
      if (size + chunk.value.byteLength > expected) {
        throw new PreparedOriginRangeUnsupportedError('Oversized prepared origin range body');
      }
      output.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
    if (size !== expected) {
      throw new PreparedOriginRangeUnsupportedError('Incomplete prepared origin range body');
    }
    return output;
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * Reconstruct a qualified prepared fMP4 via sequential verified 64KiB HTTP ranges.
 * Auth failures and aborts propagate; malformed Range/CORS/validator responses throw
 * PreparedOriginRangeUnsupportedError for a single ordinary fallback.
 */
export async function fetchPreparedOriginByRanges(
  url: string,
  signal: AbortSignal,
  fetchOrigin: typeof fetch = globalThis.fetch,
): Promise<ArrayBuffer> {
  if (!isPreparedOriginPackageSegment(url) || isPreparedOriginRangeCoolingDown(url)) {
    throw new PreparedOriginRangeUnsupportedError('Prepared origin ranges are unavailable for this segment');
  }
  const sourceSignal = bindingAbort.signal;
  const operation = new AbortController();
  const cancel = () => operation.abort();
  if (signal.aborted || sourceSignal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  sourceSignal.addEventListener('abort', cancel, { once: true });
  try {
    return await readPreparedOriginRanges(url, operation.signal, fetchOrigin);
  } finally {
    signal.removeEventListener('abort', cancel);
    sourceSignal.removeEventListener('abort', cancel);
  }
}

async function readPreparedOriginRanges(
  url: string,
  signal: AbortSignal,
  fetchOrigin: typeof fetch,
): Promise<ArrayBuffer> {
  const startedAt = performance.now();
  const active = () => !signal.aborted;
  let offset = 0;
  let total: number | null = null;
  let etag: string | null = null;
  const parts: Uint8Array[] = [];

  while (total == null || offset < total) {
    if (!active()) throw new DOMException('Prepared origin range aborted', 'AbortError');
    const inclusiveEnd = total == null
      ? offset + PREPARED_ORIGIN_RANGE_SIZE - 1
      : Math.min(offset + PREPARED_ORIGIN_RANGE_SIZE, total) - 1;
    if (inclusiveEnd < offset) {
      throw new PreparedOriginRangeUnsupportedError('Invalid prepared origin range bounds');
    }

    const part = await runExclusivePreparedOriginRange(signal, async () => {
      if (!active()) throw new DOMException('Prepared origin range aborted', 'AbortError');
      if (isPreparedOriginRangeCoolingDown(url)) throw new PreparedOriginRangeUnsupportedError('Prepared origin range cooldown');
      const headers: Record<string, string> = { Range: `bytes=${offset}-${inclusiveEnd}` };
      if (etag) headers['If-Range'] = etag;
      let response: Response;
      try {
        response = await fetchOrigin(url, {
          headers,
          signal,
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'error',
        });
      } catch (error) {
        if (isPreparedOriginRangeAbortError(error) || signal.aborted) {
          throw error instanceof DOMException
            ? error
            : new DOMException('Prepared origin range aborted', 'AbortError');
        }
        throw new PreparedOriginRangeUnsupportedError(
          error instanceof Error ? error.message : 'Prepared origin range fetch failed',
        );
      }

      if (isPreparedOriginAuthorizationStatus(response.status)) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeAuthError(response.status);
      }

      const encoding = response.headers.get('Content-Encoding');
      if (encoding && encoding.toLowerCase() !== 'identity') {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range response is compressed');
      }
      // 200 means ignored Range / failed If-Range full body — never accept.
      if (response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range response was not 206');
      }

      const contentRange = response.headers.get('Content-Range');
      const match = contentRange ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange) : null;
      if (!match) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range Content-Range missing or malformed');
      }
      const rangeStart = Number(match[1]);
      const rangeEnd = Number(match[2]);
      const rangeTotal = Number(match[3]);
      if (
        !Number.isSafeInteger(rangeStart) || !Number.isSafeInteger(rangeEnd) || !Number.isSafeInteger(rangeTotal)
        || rangeStart !== offset || rangeEnd < rangeStart || rangeTotal <= 0
        || rangeTotal > PREPARED_ORIGIN_RANGE_MAX_BYTES || rangeEnd >= rangeTotal
      ) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range Content-Range offsets invalid');
      }
      if (total == null) total = rangeTotal;
      else if (rangeTotal !== total) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range total changed');
      }
      if (rangeEnd !== Math.min(inclusiveEnd, total - 1)) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range end mismatch');
      }

      const expected = rangeEnd - rangeStart + 1;
      const contentLength = response.headers.get('Content-Length');
      if (contentLength != null) {
        if (!/^\d+$/.test(contentLength) || Number(contentLength) !== expected) {
          await response.body?.cancel().catch(() => {});
          throw new PreparedOriginRangeUnsupportedError('Prepared origin range Content-Length mismatch');
        }
      }

      const responseEtag = response.headers.get('ETag');
      if (etag == null) {
        if (!isStrongEtag(responseEtag)) {
          await response.body?.cancel().catch(() => {});
          throw new PreparedOriginRangeUnsupportedError('Prepared origin range strong ETag required');
        }
        etag = responseEtag;
      } else if (responseEtag !== etag) {
        await response.body?.cancel().catch(() => {});
        throw new PreparedOriginRangeUnsupportedError('Prepared origin range ETag changed');
      }

      return readExactPreparedOriginRangeBody(response, expected, signal);
    });

    if (!active()) throw new DOMException('Prepared origin range aborted', 'AbortError');
    parts.push(part);
    offset += part.byteLength;
    if (total != null && offset > total) {
      throw new PreparedOriginRangeUnsupportedError('Prepared origin range overshot total');
    }
  }

  if (total == null || offset !== total) {
    throw new PreparedOriginRangeUnsupportedError('Prepared origin range incomplete file');
  }
  const bytes = new Uint8Array(total);
  let writeAt = 0;
  for (const part of parts) {
    bytes.set(part, writeAt);
    writeAt += part.byteLength;
  }
  p2pLog('segment:prepared-origin-ranges', { count: parts.length, bytes: total, elapsedMs: Math.round(performance.now() - startedAt) });
  return bytes.buffer;
}
