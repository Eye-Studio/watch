import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import type { Request, Response } from 'express';
import {
  INIT_NAME,
  isAllowedPreparedRenditionFileName,
  MANIFEST_NAME,
  PACKAGE_ID_RE,
  PLAYLIST_NAME,
  ROOM_ID_RE,
  type TrustedPreparedRenditionConfig,
} from './prepared-rendition';

interface ResolvedPreparedRenditionFile {
  handle: FileHandle;
  contentType: string;
  size: number;
  etag: string;
}

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SEGMENTS = 10_000;
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const APPROVED_PREPARED_PROFILES = new Set([
  'watch-h264-1280k-aac96-fmp4-2s',
  'watch-h264-960k-aac96-fmp4-2s',
  'watch-h264-720k-aac96-fmp4-2s',
]);
const packageMetadata = new Map<string, Promise<{ directory: string; segmentCount: number }>>();
const contentEtags = new Map<string, string>();

function remember<T>(cache: Map<string, T>, key: string, value: T, max: number) {
  cache.set(key, value);
  if (cache.size > max) cache.delete(cache.keys().next().value!);
}

async function loadPackageMetadata(directory: string) {
  if ((await realpath(directory)) !== directory) throw new Error('Unexpected package path');
  const handle = await open(path.join(directory, MANIFEST_NAME), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw new Error('Invalid prepared manifest size');
    const { segment_count: segmentCount, profile } = JSON.parse(await handle.readFile('utf8'));
    if (!APPROVED_PREPARED_PROFILES.has(profile)
        || !Number.isSafeInteger(segmentCount) || segmentCount < 1 || segmentCount > MAX_SEGMENTS) {
      throw new Error('Invalid prepared package profile');
    }
    return { directory, segmentCount: segmentCount as number };
  } finally {
    await handle.close();
  }
}

async function getPackageMetadata(directory: string) {
  let metadata = packageMetadata.get(directory);
  if (!metadata) {
    metadata = loadPackageMetadata(directory).catch(error => {
      packageMetadata.delete(directory);
      throw error;
    });
    remember(packageMetadata, directory, metadata, 64);
  }
  return metadata;
}

export function parsePreparedRenditionVersion(raw: string): number | null {
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) return null;
  const version = Number(raw);
  if (!Number.isSafeInteger(version) || version < 1) return null;
  return version;
}

export async function resolvePreparedRenditionFile(
  config: TrustedPreparedRenditionConfig,
  packageId: string,
  version: number,
  fileName: string,
): Promise<ResolvedPreparedRenditionFile | null> {
  let handle: FileHandle | undefined;
  try {
    const packageDir = path.join(config.packagesRoot, packageId);
    const directory = path.join(packageDir, String(version));
    if (!(await lstat(packageDir)).isDirectory() || !(await lstat(directory)).isDirectory()) return null;
    const metadata = await getPackageMetadata(directory);
    if (!isAllowedPreparedRenditionFileName(fileName, metadata.segmentCount)) return null;

    const filename = path.join(metadata.directory, fileName);
    handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size < 1n || stat.size > BigInt(MAX_MEDIA_BYTES)) {
      await handle.close();
      return null;
    }

    const fingerprint = `${filename}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    let etag = contentEtags.get(fingerprint);
    if (!etag) {
      const bytes = await handle.readFile();
      const after = await handle.stat({ bigint: true });
      if (BigInt(bytes.length) !== stat.size || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs) {
        await handle.close();
        return null;
      }
      etag = `"${createHash('sha256').update(bytes).digest('hex')}"`;
      remember(contentEtags, fingerprint, etag, 512);
    }
    return {
      handle,
      size: Number(stat.size),
      etag,
      contentType: fileName === PLAYLIST_NAME ? 'application/vnd.apple.mpegurl' : 'video/mp4',
    };
  } catch {
    await handle?.close().catch(() => {});
    return null;
  }
}

export function validatePreparedRenditionPathParams(params: {
  roomId: string;
  packageId: string;
  version: string;
  file: string;
}): { ok: true; roomId: string; packageId: string; version: number; file: string }
  | { ok: false } {
  const { roomId, packageId, version: versionRaw, file } = params;
  if (!ROOM_ID_RE.test(roomId)) return { ok: false };
  if (!PACKAGE_ID_RE.test(packageId)) return { ok: false };
  const version = parsePreparedRenditionVersion(versionRaw);
  if (version == null) return { ok: false };
  if (
    file !== PLAYLIST_NAME
    && file !== INIT_NAME
    && !/^seg_\d{5}\.m4s$/.test(file)
  ) {
    return { ok: false };
  }
  if (file.includes('/') || file.includes('\\') || file.includes('\0') || file.includes('..')) {
    return { ok: false };
  }
  return { ok: true, roomId, packageId, version, file };
}

/** Parse a single exact byte-range interval. Rejects multipart and suffix form. */
export function parseExactSingleByteRange(
  header: string | undefined,
  size: number,
):
  | { kind: 'absent' }
  | { kind: 'range'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | { kind: 'invalid' } {
  if (header == null || header.trim() === '') return { kind: 'absent' };
  const value = header.trim();
  if (!value.toLowerCase().startsWith('bytes=')) return { kind: 'invalid' };
  const spec = value.slice('bytes='.length);
  if (!spec || spec.includes(',')) return { kind: 'invalid' };
  const match = /^(\d+)-(\d+)?$/.exec(spec);
  if (!match) return { kind: 'invalid' };
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0) return { kind: 'invalid' };
  if (size <= 0) return { kind: 'unsatisfiable' };
  if (start >= size) return { kind: 'unsatisfiable' };
  let end: number;
  if (match[2] === undefined) {
    end = size - 1;
  } else {
    end = Number(match[2]);
    if (!Number.isSafeInteger(end) || end < start) return { kind: 'invalid' };
    if (end >= size) end = size - 1;
  }
  return { kind: 'range', start, end };
}

function ifRangeMatches(ifRange: string | undefined, etag: string): boolean {
  if (ifRange == null || ifRange.trim() === '') return true;
  const raw = ifRange.trim();
  if (raw.startsWith('W/')) return false;
  if (raw.startsWith('"')) return raw === etag;
  return false;
}

export function applyPreparedRenditionPrivateHeaders(res: Response, etag: string, contentType: string) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('ETag', etag);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/**
 * Stream a resolved file with optional exact single Range.
 * Honors client abort by destroying the read stream.
 */
export async function streamPreparedRenditionFile(
  req: Request,
  res: Response,
  file: ResolvedPreparedRenditionFile,
): Promise<void> {
  applyPreparedRenditionPrivateHeaders(res, file.etag, file.contentType);

  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : undefined;
  const rangeOk = ifRangeMatches(ifRange, file.etag);
  const parsed = rangeOk
    ? parseExactSingleByteRange(rangeHeader, file.size)
    : { kind: 'absent' as const };

  if (parsed.kind === 'invalid') {
    await file.handle.close();
    res.status(400).end();
    return;
  }
  if (parsed.kind === 'unsatisfiable') {
    await file.handle.close();
    res.status(416);
    res.setHeader('Content-Range', `bytes */${file.size}`);
    res.setHeader('Content-Length', '0');
    res.end();
    return;
  }

  let start = 0;
  let end = Math.max(0, file.size - 1);
  if (parsed.kind === 'range') {
    start = parsed.start;
    end = parsed.end;
    const length = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
    res.setHeader('Content-Length', String(length));
  } else {
    res.status(200);
    res.setHeader('Content-Length', String(file.size));
  }

  if (req.method === 'HEAD' || res.destroyed) {
    await file.handle.close();
    res.end();
    return;
  }

  const stream = file.handle.createReadStream({ start, end, autoClose: true });
  res.once('close', () => { stream.destroy(); });
  stream.once('error', error => res.destroy(error));
  stream.pipe(res);
}
