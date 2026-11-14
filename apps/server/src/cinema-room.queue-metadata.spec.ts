import { CinemaRoom, CinemaRoomService } from './cinema-room.service';

describe('queue metadata preserves active playback', () => {
  function fixture(paused: boolean) {
    const room: CinemaRoom = {
      roomId: 'queue-metadata-room',
      createdAt: 1,
      updatedAt: 1,
      source: {
        sourceType: 'url',
        mediaUrl: 'https://example.test/s14e07_720.mp4',
        durationMs: 2_400_000,
        publisherSocketId: 'current-publisher',
      },
      playback: {
        positionMs: 123_456,
        paused,
        anchorStartedAtMs: paused ? null : 1_700_000_000_000,
        anchorPositionMs: paused ? null : 123_456,
        updatedAt: 1_700_000_000_000,
      },
      members: [],
      queue: [{
        id: 'selected-seven',
        sourceType: 'url',
        mediaUrl: 'https://example.test/s14e07_720.mp4',
        title: 'Original title',
        durationMs: 2_400_000,
        addedAt: 1,
      }],
      currentQueueItemId: 'selected-seven',
    };
    const store = new Map<string, string>([['cinema:v1:room:queue-metadata-room', JSON.stringify(room)]]);
    const client = {
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => { store.set(key, value); return 'OK'; }),
      eval: jest.fn(async (_script: string, options: { keys: string[]; arguments: string[] }) => {
        const current = store.get(options.keys[0]);
        if (current == null) return 0;
        if (current !== options.arguments[0]) return -1;
        store.set(options.keys[0], options.arguments[1]);
        return 1;
      }),
    };
    const lifecycle = { memberEntered: jest.fn(), memberLeft: jest.fn(), roomClosed: jest.fn() };
    return { room, service: new CinemaRoomService({ getClient: () => client } as never, lifecycle as never) };
  }

  it.each([false, true])('renaming the playing item preserves source, duration and paused=%s clock', async (paused) => {
    const { room, service } = fixture(paused);
    const updated = await service.updateQueueItem(room.roomId, 'selected-seven', {
      mediaUrl: room.source.mediaUrl!, title: 'S14 E07',
    });
    expect(updated?.source).toEqual(room.source);
    expect(updated?.playback).toEqual(room.playback);
    expect(updated?.currentQueueItemId).toBe('selected-seven');
    expect(updated?.queue?.[0]).toMatchObject({ title: 'S14 E07', durationMs: 2_400_000 });
  });

  it('normalizing whitespace around the same URL is not a source replacement', async () => {
    const { room, service } = fixture(false);
    const updated = await service.updateQueueItem(room.roomId, 'selected-seven', {
      mediaUrl: `  ${room.source.mediaUrl}  `, title: 'S14 E07',
    });
    expect(updated?.source).toEqual(room.source);
    expect(updated?.playback).toEqual(room.playback);
    expect(updated?.queue?.[0].mediaUrl).toBe(room.source.mediaUrl);
  });

  it('replacing the selected URL still starts the new source from zero', async () => {
    const { room, service } = fixture(true);
    const updated = await service.updateQueueItem(room.roomId, 'selected-seven', {
      mediaUrl: 'https://example.test/replacement.mp4', title: 'Replacement',
    });
    expect(updated?.source.mediaUrl).toBe('https://example.test/replacement.mp4');
    expect(updated?.source.durationMs).toBeUndefined();
    expect(updated?.queue?.[0].durationMs).toBeUndefined();
    expect(updated?.playback).toMatchObject({ positionMs: 0, paused: false, anchorPositionMs: 0 });
    expect(updated?.playback.anchorStartedAtMs).toEqual(expect.any(Number));
  });
});
