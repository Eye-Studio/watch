import { describe, expect, it } from 'vitest';
import { findMp4MoovRange, MAX_MP4_TITLE_MOOV_BYTES, parseMp4Title, probeMp4Title } from '../src/media/mp4Title';

const encoder = new TextEncoder();
const join = (...parts: Uint8Array[]) => {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
};
const u32 = (n: number) => { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, n); return bytes; };
const box = (type: string, ...parts: Uint8Array[]) => {
  const content = join(...parts);
  return join(u32(content.length + 8), Uint8Array.from(type, (letter) => letter.charCodeAt(0)), content);
};
const namedMoov = (title: string, padding = 0) => box('moov', box('free', new Uint8Array(padding)),
  box('udta', box('meta', u32(0), box('ilst', box('©nam', box('data', u32(1), u32(0), encoder.encode(title)))))));

describe('bounded MP4 title metadata', () => {
  it('parses UTF-8 movie name without confusing encoder or track metadata', () => {
    expect(parseMp4Title(namedMoov('Grey’s Anatomy — S14E07'))).toBe('Grey’s Anatomy — S14E07');
    expect(parseMp4Title(box('moov', box('udta', box('meta', u32(0), box('ilst', box('©too', box('data', u32(1), u32(0), encoder.encode('Lavf encoder'))))))))).toBeNull();
    expect(parseMp4Title(box('moov', box('trak', namedMoov('Track name'))))).toBeNull();
  });
  it('supports QuickTime udta name and rejects malformed atoms', () => {
    const text = encoder.encode('Лето');
    const header = new Uint8Array(4); new DataView(header.buffer).setUint16(0, text.length);
    expect(parseMp4Title(box('moov', box('udta', box('©nam', header, text))))).toBe('Лето');
    expect(parseMp4Title(join(u32(99999), encoder.encode('moov'), new Uint8Array(8)))).toBeNull();
    expect(findMp4MoovRange(join(u32(MAX_MP4_TITLE_MOOV_BYTES + 1), encoder.encode('moov')))).toBeNull();
  });
  it('does not extract URL placeholder or generated-code tags as movie names', () => {
    for (const title of ['https://media.example/private.mp4?token=secret', 'Unknown', 'Untitled', 'Video', 'S14E07']) {
      expect(parseMp4Title(namedMoov(title))).toBeNull();
    }
    expect(parseMp4Title(namedMoov('1984'))).toBe('1984');
  });
  it('reads a large fast-start moov with two bounded ranges and accepts CORS-hidden Content-Range', async () => {
    const moov = namedMoov('Real title', 20_000);
    const ftyp = box('ftyp', encoder.encode('isom0000'));
    const file = join(ftyp, moov, box('mdat', new Uint8Array(1024)));
    const ranges: string[] = [];
    const fetcher = (async (_url: unknown, options?: RequestInit) => {
      const range = (options?.headers as Record<string, string>).Range;
      ranges.push(range);
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
      const body = file.slice(Number(first), Number(last) + 1);
      return new Response(body, { status: 206, headers: { 'Content-Length': String(body.length) } });
    }) as typeof fetch;
    expect(await probeMp4Title('https://media.example/film.mp4', new AbortController().signal, fetcher)).toBe('Real title');
    expect(ranges).toEqual(['bytes=0-16383', `bytes=${ftyp.length}-${ftyp.length + moov.length - 1}`]);
  });
  it('jumps over a large mdat to trailing moov using headers, never scanning the video payload', async () => {
    const ftyp = box('ftyp', encoder.encode('isom0000'));
    const moov = namedMoov('Trailing movie title');
    const mdatLength = 50_000_000;
    const moovStart = ftyp.length + mdatLength;
    const fileLength = moovStart + moov.length;
    const prefix = new Uint8Array(16_384);
    prefix.set(ftyp);
    prefix.set(join(u32(mdatLength), encoder.encode('mdat')), ftyp.length);
    for (const exposeRange of [true, false]) {
      const ranges: string[] = [];
      let headCalls = 0;
      const fetcher = (async (_url: unknown, options?: RequestInit) => {
        if (options?.method === 'HEAD') {
          headCalls++;
          return new Response(null, { status: 200, headers: { 'Content-Length': String(fileLength) } });
        }
        const range = (options?.headers as Record<string, string>).Range;
        ranges.push(range);
        const [, firstText, lastText] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const first = Number(firstText), last = Number(lastText);
        // This virtual file deliberately has no allocated mdat payload beyond the prefix.
        expect(first === 0 || first >= moovStart).toBe(true);
        const bytes = first === 0 ? prefix : moov.slice(first - moovStart, last - moovStart + 1);
        return new Response(bytes, { status: 206, headers: {
          'Content-Length': String(bytes.length),
          ...(exposeRange ? { 'Content-Range': `bytes ${first}-${first + bytes.length - 1}/${fileLength}` } : {}),
        } });
      }) as typeof fetch;
      expect(await probeMp4Title('https://media.example/non-faststart.mp4', new AbortController().signal, fetcher)).toBe('Trailing movie title');
      expect(ranges).toEqual(['bytes=0-16383', `bytes=${moovStart}-${moovStart + 15}`, `bytes=${moovStart}-${fileLength - 1}`]);
      expect(headCalls).toBe(exposeRange ? 0 : 1);
    }
  });
  it('rejects open-ended or out-of-file boxes and limits the top-level header walk', async () => {
    const ftyp = box('ftyp', encoder.encode('isom0000'));
    const openEnded = join(u32(0), encoder.encode('mdat'), new Uint8Array(8));
    const beyondFile = join(ftyp, u32(1_000_000), encoder.encode('mdat'));
    const tooManyHeaders = join(ftyp, ...Array.from({ length: 8 }, () => box('free')), namedMoov('Too deep'));
    for (const bytes of [openEnded, beyondFile, tooManyHeaders]) {
      let calls = 0;
      const fetcher = (async () => {
        calls++;
        return new Response(bytes, { status: 206, headers: { 'Content-Length': String(bytes.length),
          'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length}` } });
      }) as typeof fetch;
      expect(await probeMp4Title('https://media.example/invalid.mp4', new AbortController().signal, fetcher)).toBeNull();
      expect(calls).toBe(1);
    }
    expect(findMp4MoovRange(openEnded)).toBeNull();
    expect(findMp4MoovRange(tooManyHeaders)).toBeNull();
  });
  it('cancels a server ignoring Range instead of consuming the movie', async () => {
    let cancelled = false;
    const fetcher = (async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 200 })) as typeof fetch;
    expect(await probeMp4Title('https://media.example/film.mp4', new AbortController().signal, fetcher)).toBeNull();
    expect(cancelled).toBe(true);
  });
  it('caps actual streamed bytes and rejects a wrong exposed range offset', async () => {
    const tooLarge = (async () => new Response(new Uint8Array(16_385), { status: 206 })) as typeof fetch;
    expect(await probeMp4Title('https://media.example/film.mp4', new AbortController().signal, tooLarge)).toBeNull();
    const wrongRange = (async () => new Response(new Uint8Array(16), { status: 206, headers: { 'Content-Range': 'bytes 1-16/1000' } })) as typeof fetch;
    expect(await probeMp4Title('https://media.example/film.mp4', new AbortController().signal, wrongRange)).toBeNull();
  });
  it('aborted or non-MP4 opens do not perform metadata requests', async () => {
    let requests = 0;
    const fetcher = (async () => { requests++; return new Response(null); }) as typeof fetch;
    const controller = new AbortController(); controller.abort();
    expect(await probeMp4Title('https://media.example/film.mp4', controller.signal, fetcher)).toBeNull();
    expect(await probeMp4Title('https://media.example/film.m3u8', new AbortController().signal, fetcher)).toBeNull();
    expect(requests).toBe(0);
  });
});
