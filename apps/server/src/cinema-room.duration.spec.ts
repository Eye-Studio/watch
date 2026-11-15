import { CinemaRoomService } from './cinema-room.service';
import { EXPECTED_URL_DURATION_LUA } from './cinema-room.duration';

describe('source-scoped duration storage', () => {
  it('sends the expected URL and duration through one atomic script, never a stale get/save', async () => {
    const room = {
      roomId: 'duration-test', createdAt: 1, updatedAt: 1,
      source: { sourceType: 'url', mediaUrl: 'https://example.test/b.mp4', durationMs: 90_000 },
      playback: { positionMs: 55_000, paused: false, anchorPositionMs: 55_000, anchorStartedAtMs: 1_000, updatedAt: 2_000 },
      members: [], queue: [], currentQueueItemId: null,
    };
    const initial = JSON.stringify({ ...room, source: { ...room.source, mediaUrl: 'https://example.test/a.mp4' } });
    const client = { eval: jest.fn(async () => [2, JSON.stringify(room)]), get: jest.fn(async () => initial), set: jest.fn() };
    const service = new CinemaRoomService({ getClient: () => client } as never, {} as never);
    const result = await service.updateSourceDuration(room.roomId, 3_600_000, 'https://example.test/a.mp4');
    expect(client.eval).toHaveBeenCalledWith(EXPECTED_URL_DURATION_LUA, {
      keys: ['cinema:v1:room:duration-test'],
      arguments: ['https://example.test/a.mp4', initial, expect.any(String)],
    });
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.set).not.toHaveBeenCalled();
    expect(result?.source.durationMs).toBe(90_000);
    expect(result?.playback).toEqual(room.playback);
  });

  it('preserves the legacy two-argument write path', async () => {
    const room = { roomId: 'legacy', source: { sourceType: 'webrtc_file', durationMs: 0 }, playback: { positionMs: 123, paused: true, updatedAt: 1 }, members: [] };
    const client = { get: jest.fn(async () => JSON.stringify(room)), set: jest.fn(async () => 'OK'), eval: jest.fn() };
    const service = new CinemaRoomService({ getClient: () => client } as never, {} as never);
    const result = await service.updateSourceDuration(room.roomId, 123_000);
    expect(result?.source.durationMs).toBe(123_000);
    expect(result?.playback).toEqual(room.playback);
    expect(client.eval).not.toHaveBeenCalled();
    expect(client.set).toHaveBeenCalled();
  });

  it('retries a same-URL CAS conflict against fresh playback instead of overwriting its clock', async () => {
    const room = { roomId: 'retry', source: { sourceType: 'url', mediaUrl: 'https://example.test/a.mp4', durationMs: 0 }, playback: { positionMs: 123, paused: true, updatedAt: 1 }, members: [], queue: [], unknown: [] };
    const fresh = { ...room, playback: { positionMs: 77_000, paused: false, updatedAt: 2 } };
    const client = {
      get: jest.fn(async () => JSON.stringify(room)),
      eval: jest.fn(async (_script: string, options: { arguments: string[] }) => [1, options.arguments[2]])
        .mockResolvedValueOnce([3, JSON.stringify(fresh)]),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, {} as never);
    const result = await service.updateSourceDuration(room.roomId, 123_000, room.source.mediaUrl);
    expect(client.eval).toHaveBeenCalledTimes(2);
    expect(result?.source.durationMs).toBe(123_000);
    expect(result?.playback).toEqual(fresh.playback);
    expect(JSON.parse(client.eval.mock.calls[1][1].arguments[2]).unknown).toEqual([]);
  });
});
